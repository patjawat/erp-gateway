#!/usr/bin/env python3
"""Check the Jenkins helper's deployment boundaries without Docker or Git."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest


HERE = Path(__file__).resolve().parent
SHA = "a" * 40
IMAGE = f"erp-platform/gateway:git-{SHA}-7"
IMAGE_ID = "sha256:" + "b" * 64


class PipelineTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="gateway-jenkins-fixture-")
        self.addCleanup(temporary.cleanup)
        self.folder = Path(temporary.name).resolve()
        self.source = self.folder / "source"
        scripts = self.source / "deploy" / "jenkins"
        scripts.mkdir(parents=True)
        self.script = scripts / "pipeline.sh"
        shutil.copyfile(HERE / "pipeline.sh", self.script)
        (self.source / "Dockerfile").write_text("FROM scratch AS gateway\n")
        (self.source / ".git").mkdir()
        self.runtime = self.folder / "runtime with spaces"
        self.runtime.mkdir()
        (self.runtime / "compose.yaml").write_text(
            "services:\n  gateway:\n    image: ${GATEWAY_IMAGE}\n")
        self.bin = self.folder / "bin"
        self.bin.mkdir()
        self.log = self.folder / "calls.jsonl"
        self.environment = dict(os.environ, PATH=str(self.bin) + os.pathsep + os.environ["PATH"],
                                CALL_LOG=str(self.log), BRANCH_NAME="main", CHANGE_ID="",
                                GATEWAY_DEPLOY_DIR=str(self.runtime),
                                FIXTURE_SHA=SHA, FIXTURE_IMAGE_ID=IMAGE_ID)
        for key in ("COMPOSE_FILE", "COMPOSE_PROJECT_NAME", "GATEWAY_IMAGE", "GATEWAY_PULL_POLICY"):
            self.environment.pop(key, None)
        self._executable("git", """import os, sys
args = sys.argv[1:]
if args and args[0] == '-C':
    args = args[2:]
if args and args[0] == 'rev-parse':
    ref = args[-1]
    if ref == 'HEAD':
        print(os.environ['FIXTURE_SHA'])
    elif ref == 'refs/remotes/origin/main':
        print(os.environ.get('FIXTURE_ORIGIN_SHA', os.environ['FIXTURE_SHA']))
    else:
        sys.exit('Unexpected git ref: ' + ref)
else:
    sys.exit('Unexpected git invocation: ' + repr(args))
""")
        self._executable("docker", """import json, os, pathlib, sys
args = sys.argv[1:]
with pathlib.Path(os.environ['CALL_LOG']).open('a') as log:
    log.write(json.dumps({'args': args, 'cwd': os.getcwd(), 'env': {
        key: os.environ.get(key) for key in ('GATEWAY_IMAGE', 'GATEWAY_PULL_POLICY',
                                            'COMPOSE_FILE', 'COMPOSE_PROJECT_NAME')}}) + '\\n')
if args and args[0] == 'build':
    sys.exit(int(os.environ.get('FAIL_BUILD', '0')))
elif args[:2] == ['image', 'inspect']:
    print(os.environ['FIXTURE_IMAGE_ID'])
elif args and args[0] == 'inspect':
    print(os.environ.get('FIXTURE_CONTAINER_IMAGE_ID', os.environ['FIXTURE_IMAGE_ID']))
elif args and args[0] == 'compose':
    command = args[1:]
    if command in (['config', '-q'], ['config', '--quiet']):
        sys.exit(int(os.environ.get('FAIL_CONFIG', '0')))
    elif command == ['config', '--images', 'gateway']:
        print(os.environ.get('FIXTURE_COMPOSE_IMAGE', os.environ['GATEWAY_IMAGE']))
    elif command and command[0] == 'up':
        sys.exit(int(os.environ.get('FAIL_UP', '0')))
    elif command == ['ps', '--all', '--quiet', 'gateway']:
        print(os.environ.get('FIXTURE_CONTAINERS', 'gateway-container'))
    elif command == ['exec', '-T', 'gateway', '/usr/local/bin/gateway', 'healthcheck']:
        sys.exit(int(os.environ.get('FAIL_HEALTHCHECK', '0')))
    else:
        sys.exit('Unexpected compose invocation: ' + repr(command))
else:
    sys.exit('Unexpected docker invocation: ' + repr(args))
""")

    def _executable(self, name, body):
        executable = self.bin / name
        executable.write_text("#!" + sys.executable + "\n" + body)
        executable.chmod(0o755)

    def run_script(self, action="build", **overrides):
        return subprocess.run(["sh", str(self.script), action, IMAGE], cwd=self.source,
                              env=dict(self.environment, **overrides), text=True,
                              capture_output=True, timeout=10)

    def calls(self):
        return list(map(json.loads, self.log.read_text().splitlines())) if self.log.exists() else []

    def commands(self):
        return [call["args"] for call in self.calls()]

    def assert_failed(self, result):
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)

    def assert_not_mutated(self):
        self.assertFalse(any(args[0] == "build" or args[:2] == ["compose", "up"]
                             for args in self.commands()))

    def test_builds_current_main_source_without_starting_container(self):
        result = self.run_script()
        self.assertEqual(result.returncode, 0, result.stderr)
        builds = [args for args in self.commands() if args[0] == "build"]
        self.assertEqual(len(builds), 1)
        build = builds[0]
        self.assertIn("--pull", build)
        self.assertEqual(build[build.index("--target") + 1], "gateway")
        self.assertEqual(build[build.index("--tag") + 1], IMAGE)
        self.assertIn("org.opencontainers.image.revision=" + SHA, build)
        self.assertEqual(Path(build[-1]), self.source)
        self.assertFalse(any(args[:2] == ["compose", "up"] for args in self.commands()))

    def test_build_failure_never_starts_container(self):
        self.assert_failed(self.run_script(FAIL_BUILD="1"))
        self.assertFalse(any(args[:2] == ["compose", "up"] for args in self.commands()))

    def test_untrusted_branch_pull_request_and_stale_checkout_are_rejected(self):
        for override in ({"BRANCH_NAME": "feature/new"}, {"CHANGE_ID": "12"},
                         {"FIXTURE_ORIGIN_SHA": "c" * 40}):
            for action in ("build", "deploy"):
                with self.subTest(override=override, action=action):
                    self.log.unlink(missing_ok=True)
                    self.assert_failed(self.run_script(action, **override))
                    self.assert_not_mutated()

    def test_compose_errors_and_ignored_image_override_prevent_mutation(self):
        for override in ({"FAIL_CONFIG": "1"}, {"FIXTURE_COMPOSE_IMAGE": "old/gateway:latest"}):
            for action in ("build", "deploy"):
                with self.subTest(override=override, action=action):
                    self.log.unlink(missing_ok=True)
                    self.assert_failed(self.run_script(action, **override))
                    self.assert_not_mutated()

    def test_invalid_runtime_paths_prevent_mutation(self):
        for path in ("", "relative", str(self.folder / "missing"), str(self.source),
                     str(self.source / "deploy")):
            with self.subTest(path=path):
                self.log.unlink(missing_ok=True)
                self.assert_failed(self.run_script(GATEWAY_DEPLOY_DIR=path))
                self.assert_not_mutated()

    def test_checkout_descendant_or_symlink_cannot_be_runtime(self):
        nested = self.source / "runtime"
        nested.mkdir()
        (nested / "compose.yaml").write_text("services: {}\n")
        linked = self.folder / "linked-runtime"
        linked.symlink_to(nested, target_is_directory=True)
        for path in (nested, linked):
            with self.subTest(path=path):
                self.log.unlink(missing_ok=True)
                self.assert_failed(self.run_script(GATEWAY_DEPLOY_DIR=str(path)))
                self.assert_not_mutated()

    def test_deploy_recreates_only_gateway_and_preserves_runtime_environment(self):
        overlays = "compose.yaml:compose.hospital-ca.yaml"
        result = self.run_script("deploy", COMPOSE_FILE=overlays, COMPOSE_PROJECT_NAME="hospital")
        self.assertEqual(result.returncode, 0, result.stderr)
        commands = self.commands()
        self.assertIn(["compose", "up", "--detach", "--wait", "--wait-timeout", "120",
                       "--no-deps", "--no-build", "--pull", "never", "gateway"], commands)
        self.assertIn(["compose", "exec", "-T", "gateway", "/usr/local/bin/gateway",
                       "healthcheck"], commands)
        self.assertFalse(any(args[0] == "build" or args[:2] == ["compose", "down"]
                             for args in commands))
        for call in self.calls():
            self.assertEqual(call["cwd"], str(self.runtime))
            self.assertEqual(call["env"], {"GATEWAY_IMAGE": IMAGE, "GATEWAY_PULL_POLICY": "never",
                                           "COMPOSE_FILE": overlays, "COMPOSE_PROJECT_NAME": "hospital"})

    def test_deploy_failure_skips_healthcheck(self):
        self.assert_failed(self.run_script("deploy", FAIL_UP="1"))
        self.assertFalse(any(args[:2] == ["compose", "exec"] for args in self.commands()))

    def test_healthcheck_failure_fails_deployment(self):
        self.assert_failed(self.run_script("deploy", FAIL_HEALTHCHECK="1"))
        self.assertTrue(any(args[:2] == ["compose", "exec"] for args in self.commands()))

    def test_wrong_running_image_or_container_count_fails_deployment(self):
        for override in ({"FIXTURE_CONTAINER_IMAGE_ID": "sha256:" + "d" * 64},
                         {"FIXTURE_CONTAINERS": "one\ntwo"}, {"FIXTURE_CONTAINERS": ""}):
            with self.subTest(override=override):
                self.log.unlink(missing_ok=True)
                self.assert_failed(self.run_script("deploy", **override))
                self.assertFalse(any(args[:2] == ["compose", "exec"] for args in self.commands()))

    def test_empty_branch_is_allowed_for_single_branch_pipeline(self):
        result = self.run_script(BRANCH_NAME="")
        self.assertEqual(result.returncode, 0, result.stderr)


if __name__ == "__main__":
    unittest.main()
