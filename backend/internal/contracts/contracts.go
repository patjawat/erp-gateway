package contracts

import "encoding/json"

const Version = "1"

type Hospital struct {
	ID       string `json:"id"`
	Code     string `json:"code"`
	Name     string `json:"name"`
	Province string `json:"province"`
}

type Login struct {
	HospitalCode string `json:"hospital_code,omitempty"`
	Username     string `json:"username"`
	Password     string `json:"password"`
}

type Token struct {
	UserID      json.RawMessage `json:"user_id"`
	AccessToken string          `json:"access_token"`
	TokenType   string          `json:"token_type"`
	ExpiresAt   int64           `json:"expires_at"`
	Scope       string          `json:"scope"`
}

type Status struct {
	HospitalCode string `json:"hospital_code"`
	APIVersion   string `json:"api_version"`
	ERPReachable bool   `json:"erp_reachable"`
	Backend      string `json:"backend"`
}

type Failure struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}
