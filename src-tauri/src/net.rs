use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use reqwest::{Client, Method, Url};
use serde::Serialize;
use std::time::Duration;
use tauri::State;

const MAX_RESPONSE_BYTES: u64 = 64 * 1024 * 1024;

pub struct HttpClient(pub Client);

impl HttpClient {
    pub fn new() -> reqwest::Result<Self> {
        let client = Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(20))
            .build()?;
        Ok(HttpClient(client))
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HttpResult {
    status: u16,
    etag: Option<String>,
    body_b64: Option<String>,
}

fn validate_target(method: &str, url: &str) -> Result<(Method, Url), String> {
    let method = match method {
        "GET" => Method::GET,
        "POST" => Method::POST,
        "PUT" => Method::PUT,
        "PATCH" => Method::PATCH,
        "DELETE" => Method::DELETE,
        other => return Err(format!("unsupported sync method: {other}")),
    };
    let parsed = Url::parse(url).map_err(|e| format!("invalid sync URL: {e}"))?;
    match parsed.scheme() {
        "https" => {}
        "http"
            if matches!(
                parsed.host_str(),
                Some("localhost" | "127.0.0.1" | "::1" | "[::1]")
            ) => {}
        _ => return Err("sync URL must use https (http is allowed only for localhost)".into()),
    }
    if !parsed.username().is_empty() || parsed.password().is_some() {
        return Err("sync URL must not contain credentials".into());
    }
    Ok((method, parsed))
}

/// Blob-API HTTP request performed in Rust so the webview never talks to the
/// network directly (no CORS, token never exposed to page scripts/storage).
#[tauri::command]
pub async fn sync_http(
    method: String,
    url: String,
    token: String,
    etag: Option<String>,
    body_b64: Option<String>,
    content_type: Option<String>,
    state: State<'_, HttpClient>,
) -> Result<HttpResult, String> {
    let (verb, parsed) = validate_target(&method, &url)?;
    let mut request = state.0.request(verb.clone(), parsed);
    if !token.is_empty() {
        request = request.bearer_auth(&token);
    }
    if let Some(etag) = etag.filter(|e| !e.is_empty()) {
        request = request.header(reqwest::header::IF_NONE_MATCH, etag);
    }
    if verb == Method::PUT || verb == Method::POST {
        let body = B64
            .decode(body_b64.unwrap_or_default())
            .map_err(|e| format!("decode request body: {e}"))?;
        let content_type = content_type
            .filter(|value| !value.is_empty())
            .unwrap_or_else(|| "application/octet-stream".into());
        request = request
            .header(reqwest::header::CONTENT_TYPE, content_type)
            .body(body);
    }
    let response = request
        .send()
        .await
        .map_err(|e| format!("sync request failed: {e}"))?;
    let status = response.status().as_u16();
    let etag = response
        .headers()
        .get(reqwest::header::ETAG)
        .and_then(|v| v.to_str().ok())
        .map(|v| v.trim().trim_matches('"').to_string());
    if let Some(len) = response.content_length() {
        if len > MAX_RESPONSE_BYTES {
            return Err("sync response too large".into());
        }
    }
    let bytes = if status == 304 {
        Vec::new()
    } else {
        let bytes = response
            .bytes()
            .await
            .map_err(|e| format!("read sync response: {e}"))?;
        if bytes.len() as u64 > MAX_RESPONSE_BYTES {
            return Err("sync response too large".into());
        }
        bytes.to_vec()
    };
    let body_b64 = if bytes.is_empty() {
        None
    } else {
        Some(B64.encode(&bytes))
    };
    Ok(HttpResult {
        status,
        etag,
        body_b64,
    })
}

#[cfg(test)]
mod tests {
    use super::validate_target;

    #[test]
    fn allows_https_and_http_on_localhost_only() {
        assert!(validate_target("GET", "https://sync.example.com/v1/list").is_ok());
        assert!(validate_target("PUT", "https://sync.example.com:8443/v1/obj/k").is_ok());
        assert!(validate_target("GET", "http://localhost:8787/v1/obj/k").is_ok());
        assert!(validate_target("GET", "http://127.0.0.1:8787/v1/obj/k").is_ok());
        assert!(validate_target("GET", "http://[::1]:8787/v1/obj/k").is_ok());
        assert!(validate_target("GET", "http://example.com/v1/list").is_err());
        assert!(validate_target("GET", "ftp://example.com/v1/list").is_err());
        assert!(validate_target("GET", "not a url").is_err());
        assert!(validate_target("DELETE", "https://sync.example.com/v1/obj/k").is_ok());
        assert!(validate_target("POST", "https://sync.example.com/v1/delete-outline").is_ok());
        assert!(validate_target("PATCH", "https://sync.example.com/v1/obj/k").is_ok());
        assert!(validate_target("GET", "https://user:pass@sync.example.com/v1/list").is_err());
    }
}
