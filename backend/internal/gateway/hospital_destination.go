package gateway

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/url"
)

var errDestinationProof = errors.New("hospital destination proof is invalid")

type destinationProof struct {
	Version          int    `json:"version"`
	Fingerprint      string `json:"fingerprint"`
	ConnectionStatus string `json:"connection_status"`
	CheckedAt        *int64 `json:"checked_at"`
	ApprovalStatus   string `json:"approval_status"`
	Enabled          bool   `json:"enabled"`
}

func destinationFingerprint(h Hospital) (string, error) {
	u, err := parseUpstreamURL(h.APIURL, true)
	if err != nil || h.ID == "" || !codePattern.MatchString(h.Code) || len(h.key) == 0 || len(h.key) > 1024 {
		return "", errDestinationProof
	}
	body, err := json.Marshal(struct {
		ID, Code, URL, Name, Province string
		Key                           []byte
	}{h.ID, h.Code, u.String(), h.Name, h.Province, h.key})
	if err != nil {
		return "", errDestinationProof
	}
	sum := sha256.Sum256(body)
	return hex.EncodeToString(sum[:]), nil
}

func (s *Store) sealDestinationProof(h Hospital) ([]byte, error) {
	fingerprint, err := destinationFingerprint(h)
	if err != nil {
		return nil, err
	}
	if (h.ApprovalStatus != "pending" && h.ApprovalStatus != "approved") || (h.Enabled && h.ApprovalStatus != "approved") ||
		(h.ConnectionStatus != "unknown" && h.ConnectionStatus != "online" && h.ConnectionStatus != "offline") {
		return nil, errDestinationProof
	}
	body, err := json.Marshal(destinationProof{1, fingerprint, h.ConnectionStatus, h.CheckedAt, h.ApprovalStatus, h.Enabled})
	if err != nil {
		return nil, err
	}
	return s.encrypt("hospital-destination:v1:"+h.ID, string(body))
}

func (s *Store) verifyDestinationProof(h Hospital) (destinationProof, error) {
	var proof destinationProof
	if len(h.destinationProof) > 8192 {
		return proof, errDestinationProof
	}
	plain, err := s.decrypt("hospital-destination:v1:"+h.ID, h.destinationProof)
	if err != nil || json.Unmarshal([]byte(plain), &proof) != nil || proof.Version != 1 {
		return proof, errDestinationProof
	}
	fingerprint, err := destinationFingerprint(h)
	if err != nil || proof.Fingerprint != fingerprint || proof.ConnectionStatus != h.ConnectionStatus ||
		proof.ApprovalStatus != h.ApprovalStatus || proof.Enabled != h.Enabled ||
		(proof.CheckedAt == nil) != (h.CheckedAt == nil) || (proof.CheckedAt != nil && *proof.CheckedAt != *h.CheckedAt) {
		return destinationProof{}, errDestinationProof
	}
	if (proof.ApprovalStatus != "pending" && proof.ApprovalStatus != "approved") || (proof.Enabled && proof.ApprovalStatus != "approved") ||
		(proof.ConnectionStatus != "unknown" && proof.ConnectionStatus != "online" && proof.ConnectionStatus != "offline") {
		return destinationProof{}, errDestinationProof
	}
	return proof, nil
}

func sameDestinationSnapshot(a, b Hospital) bool {
	aFingerprint, aErr := destinationFingerprint(a)
	bFingerprint, bErr := destinationFingerprint(b)
	return aErr == nil && bErr == nil && aFingerprint == bFingerprint && bytes.Equal(a.key, b.key)
}

// probe is a private call-site capability; no HTTP field selects this exception.
func (s *Server) destinationFor(ctx context.Context, snapshot Hospital, probe bool) (Hospital, *url.URL, error) {
	current, err := s.config.Store.hospital(ctx, "id", snapshot.ID)
	if err != nil {
		return Hospital{}, nil, err
	}
	if !sameDestinationSnapshot(current, snapshot) {
		return Hospital{}, nil, errConfigChanged
	}
	if _, err = s.config.Store.verifyDestinationProof(current); err != nil {
		return Hospital{}, nil, err
	}
	u, err := parseUpstreamURL(current.APIURL, s.config.AllowHTTPUpstream)
	if err != nil {
		return Hospital{}, nil, err
	}
	if !probe && !active(current) {
		return Hospital{}, nil, errDisabled
	}
	return current, u, nil
}
