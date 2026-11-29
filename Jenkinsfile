pipeline {
    // Existing Jenkins container uses this server's Docker daemon and mounts.
    agent { label 'built-in' }

    environment {
        GATEWAY_DEPLOY_DIR = '/home/cpherp/web-server/erp-gateway'
    }

    options {
        skipDefaultCheckout(true)
        disableConcurrentBuilds()
        timeout(time: 45, unit: 'MINUTES')
        buildDiscarder(logRotator(numToKeepStr: '20'))
        timestamps()
    }

    triggers {
        githubPush()
    }

    stages {
        stage('Checkout main') {
            steps {
                checkout scm
                script {
                    def revision = sh(script: 'git rev-parse HEAD', returnStdout: true).trim()
                    env.GATEWAY_IMAGE = "erp-platform/gateway:git-${revision}-b${env.BUILD_NUMBER}"
                }
            }
        }

        stage('Build Gateway source') {
            steps {
                sh 'sh deploy/jenkins/pipeline.sh build "$GATEWAY_IMAGE"'
            }
        }

        stage('Start Gateway and check health') {
            steps {
                sh 'sh deploy/jenkins/pipeline.sh deploy "$GATEWAY_IMAGE"'
            }
        }
    }
}
