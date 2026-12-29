//! A Mac bridge uses the same routine protocol and destination policy as a
//! hosted webhook. Only the Keychain sees the persistent route.
use super::*;

const ENDPOINT: &str = "https://api2.cursor.sh/automations/webhook/";
const INVALID_ROUTE: &str =
    "Enter the routine POST URL and its key without the Authorization prefix.";
const STORAGE: &str = "Check this Mac’s Keychain and set up the local bridge again.";

#[derive(Serialize, Deserialize)]
pub(super) struct Trigger {
    url: String,
    key: String,
}

impl Trigger {
    pub(super) fn parse(input: &Value) -> Result<Option<Self>> {
        let url = input["url"].as_str().unwrap_or_default();
        let key = input["key"].as_str().unwrap_or_default();
        if key.is_empty() && url.is_empty() {
            return Ok(None);
        }
        let trigger = Self {
            url: url.into(),
            key: key.into(),
        };
        trigger.validate()?;
        Ok(Some(trigger))
    }

    fn validate(&self) -> Result<()> {
        let id = self.url.strip_prefix(ENDPOINT).ok_or(INVALID_ROUTE)?;
        let value = self.key.trim_end_matches('=');
        if !(1..=256).contains(&id.len())
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
            || value.is_empty()
            || self.key.len() > 2048
            || self.key.len() - value.len() > 2
            || !value
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_+.~/-".contains(&b))
        {
            return Err(INVALID_ROUTE.into());
        }
        Ok(())
    }

    pub(super) async fn save(self, scope: &Scope, slot: Uuid) -> Result<()> {
        let profile = scope.profile.clone();
        tokio::task::spawn_blocking(move || {
            crate::auth::bridge_credential(&profile, slot)?
                .set_password(&json!(self).to_string())
                .map_err(|_| STORAGE.to_owned())
        })
        .await
        .map_err(|_| STORAGE)?
    }

    pub(super) async fn load(scope: &Scope, slot: Uuid) -> Result<Self> {
        let profile = scope.profile.clone();
        let trigger: Self = tokio::task::spawn_blocking(move || {
            let raw = crate::auth::bridge_credential(&profile, slot)?
                .get_password()
                .map_err(|_| STORAGE)?;
            serde_json::from_str::<Self>(&raw).map_err(|_| STORAGE.to_owned())
        })
        .await
        .map_err(|_| STORAGE)??;
        trigger.validate()?;
        Ok(trigger)
    }

    pub(super) async fn forget(scope: &Scope, slot: Option<Uuid>) -> Result<()> {
        let Some(slot) = slot else { return Ok(()) };
        let profile = scope.profile.clone();
        tokio::task::spawn_blocking(move || {
            match crate::auth::bridge_credential(&profile, slot)?.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                _ => Err(STORAGE.into()),
            }
        })
        .await
        .map_err(|_| STORAGE)?
    }

    fn transport() -> reqwest::ClientBuilder {
        reqwest::Client::builder()
            .https_only(true)
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .timeout(Duration::from_secs(8))
    }

    fn request(&self, event: Uuid) -> Result<reqwest::RequestBuilder> {
        self.validate()?;
        let client = Self::transport().build().map_err(|_| STALE)?;
        Ok(client
            .post(&self.url)
            .bearer_auth(&self.key)
            .json(&json!({"eventId":event})))
    }

    pub(super) async fn deliver(&self, event: Uuid) -> Result<()> {
        Self::send(self.request(event)?).await
    }

    async fn send(request: reqwest::RequestBuilder) -> Result<()> {
        let response = request.send().await.map_err(|_| STALE)?;
        // HTTP acceptance is not pickup. Only the dedicated connector can
        // acknowledge this event through the service.
        if response.status() != reqwest::StatusCode::OK {
            return Err(STALE.into());
        }
        Ok(())
    }
}

#[test]
fn only_the_private_event_reference_reaches_an_allowlisted_trigger() {
    let url = format!("{ENDPOINT}demo_1-fixture");
    let parse = |url: &str, key: &str| Trigger::parse(&json!({"url":url,"key":key}));
    for bad in [
        "https://example.invalid/routine",
        "http://api2.cursor.sh/automations/webhook/demo",
        "https://api2.cursor.sh@example.invalid/automations/webhook/demo",
        ENDPOINT,
        &format!("{url}?query"),
        &format!("{url}/.."),
        &format!("{url}%0a"),
        &format!("{ENDPOINT}{}", "x".repeat(257)),
    ] {
        assert!(parse(bad, "sample").is_err());
    }
    for bad in [
        "",
        "\r\n",
        "Bearer demo",
        "==",
        "bad===",
        "bad=key",
        &"x".repeat(2049),
    ] {
        assert!(parse(&url, bad).is_err());
    }
    let event = Uuid::new_v4();
    let request = parse(&url, "fixture_+/==")
        .unwrap()
        .unwrap()
        .request(event)
        .unwrap()
        .build()
        .unwrap();
    assert_eq!(request.method(), "POST");
    assert_eq!(request.url().as_str(), url);
    assert_eq!(request.headers()["Authorization"], "Bearer fixture_+/==");
    assert_eq!(request.headers()["Content-Type"], "application/json");
    assert_eq!(
        request.body().unwrap().as_bytes().unwrap(),
        json!({"eventId":event}).to_string().as_bytes()
    );
}

#[tokio::test]
async fn only_http_200_is_accepted_and_redirects_and_lost_replies_are_not_replayed() {
    use crate::test_http::read_request;
    use tokio::io::{AsyncWriteExt, BufReader};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let endpoint = format!("http://{}/wake", listener.local_addr().unwrap());
    let transport = Trigger::transport().https_only(false).build().unwrap();
    let statuses = [200, 202, 307, 0];
    let server = tokio::spawn(async move {
        for status in statuses {
            let mut socket = BufReader::new(listener.accept().await.unwrap().0);
            let (route, body) = read_request(&mut socket).await;
            assert_eq!(route, "POST /wake");
            assert_eq!(body, json!({"attempt":status}));
            if status != 0 {
                let response=format!("HTTP/1.1 {status} Status\r\nContent-Length: 0\r\nLocation: /forbidden\r\nConnection: close\r\n\r\n");
                socket.write_all(response.as_bytes()).await.unwrap();
            }
        }
        assert!(
            tokio::time::timeout(Duration::from_millis(100), listener.accept())
                .await
                .is_err()
        );
    });
    for status in statuses {
        let req = transport.post(&endpoint).json(&json!({"attempt":status}));
        assert_eq!(Trigger::send(req).await.is_ok(), status == 200);
    }
    server.await.unwrap();
}
