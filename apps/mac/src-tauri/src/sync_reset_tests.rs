use super::*;
use crate::host::{CapabilitiesFuture, Host, LimitedSignal, TokenFuture, TokenSource};
use crate::test_home::TestHome;
use serde_json::{json, Value};
use std::{
    path::PathBuf,
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex,
    },
};
use tokio::io::BufReader;
use uuid::Uuid;

/// A host whose token is fixed and whose checkout check can fail on a chosen
/// call. Only the thread that installs it sees it.
struct TestHost {
    token: &'static str,
    standalone: Option<String>,
    checks: AtomicUsize,
    fail_at: AtomicUsize,
}

impl TestHost {
    fn install(standalone: Option<&str>) -> (&'static Self, crate::host::Replaced) {
        let host: &'static Self = Box::leak(Box::new(Self {
            token: "test-token",
            standalone: standalone.map(str::to_owned),
            checks: AtomicUsize::new(0),
            fail_at: AtomicUsize::new(0),
        }));
        (host, crate::host::replace(host))
    }

    fn checks(&self) -> usize {
        self.checks.load(Ordering::SeqCst)
    }

    fn fail_on(&self, call: usize) {
        self.fail_at.store(call, Ordering::SeqCst);
    }
}

impl TokenSource for TestHost {
    fn token<'a>(&'a self, _: &'a str, _: &'a str) -> TokenFuture<'a> {
        let token = self.token;
        Box::pin(async move { Ok(token.to_owned()) })
    }

    fn fresh_token(&self, _: &str, _: &str) -> Result<Option<String>> {
        Ok(Some(self.token.to_owned()))
    }
}

impl Host for TestHost {
    fn tokens(&self) -> &dyn TokenSource {
        self
    }

    fn standalone_project(&self) -> Option<&str> {
        self.standalone.as_deref()
    }

    fn check_checkout(&self) -> Result<()> {
        let call = self.checks.fetch_add(1, Ordering::SeqCst) + 1;
        if call == self.fail_at.load(Ordering::SeqCst) {
            return Err(crate::host::CHECKOUT_CHANGED.into());
        }
        Ok(())
    }

    fn account_changing(&self, _: &str) -> Result<()> {
        Ok(())
    }

    fn account_changed(&self) {}

    fn record_usage(&self, _: &str, _: &str, _: &[&str], _: Option<LimitedSignal>) {}

    fn update_pending(&self) -> bool {
        false
    }

    fn profile(&self) -> &str {
        "test"
    }

    fn executable(&self) -> std::io::Result<PathBuf> {
        std::env::current_exe()
    }

    fn capabilities(&self, _: String) -> CapabilitiesFuture<'_> {
        Box::pin(async { Err("not used".into()) })
    }

    fn signed_in_user(&self) -> Result<Value> {
        Ok(json!({"id":"test-owner"}))
    }

    fn record_outcome(&self, _: &str, _: &str, _: &'static str) {}
}

/// A service that answers each pull with `responder`, recording every route.
struct PullServer {
    origin: String,
    routes: Arc<Mutex<Vec<String>>>,
    task: tokio::task::JoinHandle<()>,
}

impl PullServer {
    async fn start(mut responder: impl FnMut(&str) -> (u16, Value) + Send + 'static) -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let routes = Arc::new(Mutex::new(Vec::new()));
        let recorded = Arc::clone(&routes);
        let task = tokio::spawn(async move {
            loop {
                let (socket, _) = listener.accept().await.unwrap();
                let mut socket = BufReader::new(socket);
                let (route, _) = crate::test_http::read_head(&mut socket).await;
                recorded.lock().unwrap().push(route.clone());
                let (status, response) = responder(&route);
                crate::test_http::respond(socket, status, &response).await;
            }
        });
        Self {
            origin,
            routes,
            task,
        }
    }

    fn routes(&self) -> Vec<String> {
        self.routes.lock().unwrap().clone()
    }
}

impl Drop for PullServer {
    fn drop(&mut self) {
        self.task.abort();
    }
}

struct Fixture {
    db: rusqlite::Connection,
    id: String,
    owner: String,
    _home: TestHome,
}

impl Fixture {
    fn new() -> Self {
        let home = TestHome::new(tempfile::tempdir().unwrap());
        home.create_project();
        let db = db::open().unwrap();
        let owner = Uuid::new_v4().to_string();
        db::set(&db, "user", &json!(owner)).unwrap();
        let id = Uuid::new_v4().to_string();
        let root = home.path().join("project");
        let project = json!({
            "id": id,
            "name": "reset-test",
            "path": root,
            "governed": true,
            "role": "owner",
            "sharing": {"memory": true, "skill": true}
        });
        db::upsert(&db, "projects", &id, "", &project).unwrap();
        Self {
            db,
            id,
            owner,
            _home: home,
        }
    }

    fn connect(&self, origin: &str) {
        db::set(&self.db, "config", &json!({"apiUrl": origin})).unwrap();
    }

    fn set_position(&self, cursor: i64, policy_revision: i64) {
        self.db
            .execute(
                "INSERT INTO cursors VALUES(?1,?2)
                 ON CONFLICT(project) DO UPDATE SET cursor=excluded.cursor",
                params![self.id, cursor],
            )
            .unwrap();
        db::set(
            &self.db,
            &format!("policyRevision:{}", self.id),
            &json!(policy_revision),
        )
        .unwrap();
    }

    fn cursor(&self) -> i64 {
        self.db
            .query_row(
                "SELECT cursor FROM cursors WHERE project=?",
                [&self.id],
                |row| row.get(0),
            )
            .unwrap_or(0)
    }

    fn policy_revision(&self) -> Value {
        db::get(&self.db, &format!("policyRevision:{}", self.id)).unwrap()
    }

    fn stage(&self, events: &[Value]) {
        let tx = self.db.unchecked_transaction().unwrap();
        crate::governance::stage_reset_page(&tx, &self.id, events).unwrap();
        tx.commit().unwrap();
    }

    fn set_reset_state(&self, state: &Value) {
        db::set(
            &self.db,
            &crate::governance::reset_state_key(&self.id),
            state,
        )
        .unwrap();
    }

    fn reset_state(&self) -> Value {
        db::get(&self.db, &crate::governance::reset_state_key(&self.id)).unwrap()
    }

    fn staged_count(&self) -> i64 {
        self.db
            .query_row(
                "SELECT count(*) FROM reset_events WHERE project=?",
                [&self.id],
                |row| row.get(0),
            )
            .unwrap()
    }

    fn cached_ids(&self) -> Vec<String> {
        let mut ids: Vec<String> = db::rows(
            &self.db,
            "SELECT value FROM resources WHERE project=?",
            &[&self.id],
        )
        .unwrap()
        .iter()
        .map(|resource| resource["resourceId"].as_str().unwrap().to_owned())
        .collect();
        ids.sort();
        ids
    }
}

fn resource(project: &str, revision: u64, label: &str) -> Value {
    json!({
        "resourceId": Uuid::new_v4().to_string(),
        "projectId": project,
        "kind": "memory",
        "source": "shared",
        "logicalPath": format!("knowledge/{label}.md"),
        "title": label,
        "revision": revision,
        "deleted": false,
        "owner": "teammate",
        "updatedBy": "teammate",
        "access": {"mode": "read"},
        "files": []
    })
}

fn reset_event(resource: Value) -> Value {
    json!({
        "resource": resource,
        "conflicts": [],
        "related": [],
        "activity": null
    })
}

fn sorted(mut resources: Vec<Value>) -> Vec<Value> {
    resources.sort_by(|a, b| {
        (
            a["revision"].as_i64().unwrap_or(0),
            a["resourceId"].as_str().unwrap_or(""),
        )
            .cmp(&(
                b["revision"].as_i64().unwrap_or(0),
                b["resourceId"].as_str().unwrap_or(""),
            ))
    });
    resources
}

fn query_param(route: &str, name: &str) -> Option<String> {
    let query = route.split_once('?')?.1;
    query.split('&').find_map(|pair| {
        let (key, value) = pair.split_once('=')?;
        (key == name).then(|| value.to_owned())
    })
}

fn cursor_after(resource: &Value) -> Option<(i64, String)> {
    Some((
        resource["revision"].as_i64()?,
        resource["resourceId"].as_str()?.to_owned(),
    ))
}

/// One paginated reset reply, matching the service's reset ordering and cursor.
fn reset_reply(
    snapshot: &[Value],
    requested_cursor: Option<&str>,
    page_size: usize,
    policy_revision: i64,
    maximum: i64,
    legacy: bool,
) -> Value {
    let (events, has_more, next_cursor): (Vec<Value>, bool, Option<String>) = if legacy {
        (
            snapshot.iter().cloned().map(reset_event).collect(),
            false,
            None,
        )
    } else {
        let after = requested_cursor.and_then(|cursor| cursor.split_once(':'));
        let remaining: Vec<Value> = snapshot
            .iter()
            .filter(|resource| {
                let Some((revision, id)) = after else {
                    return true;
                };
                let Ok(revision) = revision.parse::<i64>() else {
                    return true;
                };
                cursor_after(resource).is_some_and(|at| at > (revision, id.to_owned()))
            })
            .cloned()
            .collect();
        let has_more = remaining.len() > page_size;
        let page: Vec<Value> = remaining.into_iter().take(page_size).collect();
        let next = if has_more {
            page.last()
                .and_then(cursor_after)
                .map(|(revision, id)| format!("{revision}:{id}"))
        } else {
            None
        };
        (page.into_iter().map(reset_event).collect(), has_more, next)
    };
    let mut response = json!({
        "events": events,
        "cursor": maximum,
        "hasMore": has_more,
        "reset": true,
        "governed": true,
        "policyRevision": policy_revision,
        "requests": [],
        "presence": [],
        "heldMemoryIds": []
    });
    if let Some(cursor) = next_cursor {
        response["resetCursor"] = json!(cursor);
    }
    response
}

fn status_error() -> (u16, Value) {
    (503, json!({"error": "Service unavailable"}))
}

#[tokio::test(flavor = "current_thread")]
async fn reset_pages_stage_incrementally_and_resume_after_an_interrupted_page() {
    let mut f = Fixture::new();
    let old = resource(&f.id, 1, "old");
    db::upsert(
        &f.db,
        "resources",
        old["resourceId"].as_str().unwrap(),
        &f.id,
        &old,
    )
    .unwrap();
    f.set_position(5, 1);
    let snapshot = sorted(vec![
        resource(&f.id, 1, "a"),
        resource(&f.id, 1, "b"),
        resource(&f.id, 1, "c"),
        resource(&f.id, 1, "d"),
    ]);
    let first_page_cursor = cursor_after(&snapshot[1]).map(|(r, id)| format!("{r}:{id}"));
    let mut requests = 0;
    let page_snapshot = snapshot.clone();
    let server = PullServer::start(move |route| {
        requests += 1;
        if requests == 2 {
            return status_error();
        }
        let cursor = query_param(route, "resetCursor");
        (
            200,
            reset_reply(&page_snapshot, cursor.as_deref(), 2, 2, 100, false),
        )
    })
    .await;
    let (host, _replaced) = TestHost::install(None);
    f.connect(&server.origin);

    let error = pull(&f.owner, &mut f.db, &f.id, "Reset test")
        .await
        .unwrap_err();
    assert!(
        error.contains("503") || error.contains("unavailable"),
        "{error}"
    );
    assert_eq!(f.staged_count(), 2, "the first page is staged durably");
    assert_eq!(
        f.reset_state(),
        json!({"cursor": first_page_cursor.clone(), "policyRevision": 2})
    );
    assert_eq!(f.cursor(), 5);
    assert_eq!(f.policy_revision(), json!(1));
    assert_eq!(
        f.cached_ids(),
        vec![old["resourceId"].as_str().unwrap().to_owned()],
        "no files or cached resources change before the final page"
    );

    let result = pull(&f.owner, &mut f.db, &f.id, "Reset test")
        .await
        .unwrap();
    assert!(result.is_none(), "the desktop pass saves its own position");
    assert_eq!(
        server.routes(),
        vec![
            format!("GET /v2/sync/pull?projectId={}&cursor=5&governance=1&resetPage=1&policyRevision=1", f.id),
            format!("GET /v2/sync/pull?projectId={}&cursor=5&governance=1&resetPage=1&policyRevision=1&resetCursor={}", f.id, first_page_cursor.clone().unwrap()),
            format!("GET /v2/sync/pull?projectId={}&cursor=5&governance=1&resetPage=1&policyRevision=1&resetCursor={}", f.id, first_page_cursor.unwrap()),
        ],
        "the second pass resumes from the staged page instead of page one"
    );
    assert_eq!(f.staged_count(), 0);
    assert!(f.reset_state().is_null());
    assert_eq!(f.cursor(), 100);
    assert_eq!(f.policy_revision(), json!(2));
    let mut expected: Vec<String> = snapshot
        .iter()
        .map(|resource| resource["resourceId"].as_str().unwrap().to_owned())
        .collect();
    expected.sort();
    assert_eq!(f.cached_ids(), expected);
    assert!(host.checks() >= 2);
}

#[tokio::test(flavor = "current_thread")]
async fn interrupted_final_apply_retries_the_final_page_without_duplicating_staged_rows() {
    let mut f = Fixture::new();
    let old = resource(&f.id, 1, "old");
    db::upsert(
        &f.db,
        "resources",
        old["resourceId"].as_str().unwrap(),
        &f.id,
        &old,
    )
    .unwrap();
    f.set_position(5, 1);
    let snapshot = sorted(vec![
        resource(&f.id, 1, "a"),
        resource(&f.id, 1, "b"),
        resource(&f.id, 1, "c"),
        resource(&f.id, 1, "d"),
    ]);
    let first_page_cursor = cursor_after(&snapshot[1]).map(|(r, id)| format!("{r}:{id}"));
    let page_snapshot = snapshot.clone();
    let server = PullServer::start(move |route| {
        let cursor = query_param(route, "resetCursor");
        (
            200,
            reset_reply(&page_snapshot, cursor.as_deref(), 2, 2, 100, false),
        )
    })
    .await;
    let (host, _replaced) = TestHost::install(None);
    f.connect(&server.origin);

    // Calls: page 1 fetch, page 2 fetch, then the check before applying.
    host.fail_on(3);
    let error = pull(&f.owner, &mut f.db, &f.id, "Reset test")
        .await
        .unwrap_err();
    assert_eq!(error, crate::host::CHECKOUT_CHANGED);
    assert_eq!(
        f.staged_count(),
        4,
        "the final page is staged before cleanup"
    );
    assert_eq!(
        f.reset_state(),
        json!({"cursor": first_page_cursor.clone(), "policyRevision": 2})
    );
    assert_eq!(f.cursor(), 5);
    assert_eq!(f.policy_revision(), json!(1));
    assert_eq!(
        f.cached_ids(),
        vec![old["resourceId"].as_str().unwrap().to_owned()],
        "cleanup does not run when checkout revalidation fails"
    );

    host.fail_on(0);
    pull(&f.owner, &mut f.db, &f.id, "Reset test")
        .await
        .unwrap();
    let routes = server.routes();
    assert_eq!(routes.len(), 3);
    assert!(routes[2].contains(&format!("resetCursor={}", first_page_cursor.unwrap())));
    assert_eq!(f.staged_count(), 0);
    assert!(f.reset_state().is_null());
    assert_eq!(f.cursor(), 100);
    assert_eq!(f.policy_revision(), json!(2));
    let mut expected: Vec<String> = snapshot
        .iter()
        .map(|resource| resource["resourceId"].as_str().unwrap().to_owned())
        .collect();
    expected.sort();
    assert_eq!(f.cached_ids(), expected);
}

#[tokio::test(flavor = "current_thread")]
async fn policy_change_during_paging_discards_staged_pages_and_restarts() {
    let mut f = Fixture::new();
    let old = resource(&f.id, 1, "old");
    db::upsert(
        &f.db,
        "resources",
        old["resourceId"].as_str().unwrap(),
        &f.id,
        &old,
    )
    .unwrap();
    f.set_position(5, 1);
    let second_policy = sorted(vec![
        resource(&f.id, 1, "two-a"),
        resource(&f.id, 1, "two-b"),
        resource(&f.id, 1, "two-c"),
        resource(&f.id, 1, "two-d"),
    ]);
    let third_policy = sorted(vec![
        resource(&f.id, 1, "three-a"),
        resource(&f.id, 1, "three-b"),
        resource(&f.id, 1, "three-c"),
    ]);
    let old_cursor = cursor_after(&second_policy[1]).map(|(r, id)| format!("{r}:{id}"));
    let policy_three = third_policy.clone();
    let mut requests = 0;
    let server = PullServer::start(move |route| {
        requests += 1;
        // The policy and snapshot change after the first page was delivered.
        let (policy, snapshot) = if requests == 1 {
            (2, &second_policy)
        } else {
            (3, &policy_three)
        };
        let cursor = query_param(route, "resetCursor");
        (
            200,
            reset_reply(snapshot, cursor.as_deref(), 2, policy, 100, false),
        )
    })
    .await;
    let (_host, _replaced) = TestHost::install(None);
    f.connect(&server.origin);

    pull(&f.owner, &mut f.db, &f.id, "Reset test")
        .await
        .unwrap();
    let routes = server.routes();
    assert_eq!(routes.len(), 4, "{routes:?}");
    let first_cursor = old_cursor.unwrap();
    assert!(!routes[0].contains("resetCursor="));
    assert!(routes[1].contains(&format!("resetCursor={first_cursor}")));
    assert!(
        !routes[2].contains("resetCursor="),
        "a changed policy restarts from page one: {:?}",
        routes[2]
    );
    assert!(routes[3].contains("resetCursor="));
    assert_eq!(f.staged_count(), 0);
    assert!(f.reset_state().is_null());
    assert_eq!(f.cursor(), 100);
    assert_eq!(f.policy_revision(), json!(3));
    let mut expected: Vec<String> = third_policy
        .iter()
        .map(|resource| resource["resourceId"].as_str().unwrap().to_owned())
        .collect();
    expected.sort();
    assert_eq!(
        f.cached_ids(),
        expected,
        "only the final policy's snapshot remains"
    );
}

#[tokio::test(flavor = "current_thread")]
async fn older_server_full_reset_replaces_previously_staged_pages() {
    let mut f = Fixture::new();
    let old = resource(&f.id, 1, "old");
    db::upsert(
        &f.db,
        "resources",
        old["resourceId"].as_str().unwrap(),
        &f.id,
        &old,
    )
    .unwrap();
    f.set_position(5, 1);
    let staged = reset_event(resource(&f.id, 1, "staged"));
    f.stage(std::slice::from_ref(&staged));
    f.set_reset_state(&json!({
        "cursor": "1:ffffffff-ffff-4fff-8fff-ffffffffffff",
        "policyRevision": 2
    }));
    let snapshot = sorted(vec![
        resource(&f.id, 1, "full-a"),
        resource(&f.id, 1, "full-b"),
        resource(&f.id, 1, "full-c"),
    ]);
    let legacy_snapshot = snapshot.clone();
    let server = PullServer::start(move |_| {
        // An older service ignores resetPage and resetCursor, and sends the
        // complete reset snapshot once with no resetCursor.
        (
            200,
            reset_reply(&legacy_snapshot, None, usize::MAX, 2, 100, true),
        )
    })
    .await;
    let (_host, _replaced) = TestHost::install(None);
    f.connect(&server.origin);

    pull(&f.owner, &mut f.db, &f.id, "Reset test")
        .await
        .unwrap();
    let routes = server.routes();
    assert_eq!(routes.len(), 1);
    assert!(routes[0].contains("resetPage=1"));
    assert!(routes[0].contains("resetCursor=1:ffffffff-ffff-4fff-8fff-ffffffffffff"));
    assert_eq!(f.staged_count(), 0, "stale staged rows are cleared");
    assert!(f.reset_state().is_null());
    assert_eq!(f.cursor(), 100);
    assert_eq!(f.policy_revision(), json!(2));
    let mut expected: Vec<String> = snapshot
        .iter()
        .map(|resource| resource["resourceId"].as_str().unwrap().to_owned())
        .collect();
    expected.sort();
    assert_eq!(f.cached_ids(), expected);
}

#[tokio::test(flavor = "current_thread")]
async fn a_normal_feed_clears_abandoned_staged_reset_rows() {
    let mut f = Fixture::new();
    let old = resource(&f.id, 1, "old");
    db::upsert(
        &f.db,
        "resources",
        old["resourceId"].as_str().unwrap(),
        &f.id,
        &old,
    )
    .unwrap();
    f.set_position(10, 2);
    f.stage(&[reset_event(resource(&f.id, 1, "abandoned"))]);
    let added = resource(&f.id, 2, "added");
    let added_for_response = added.clone();
    let server = PullServer::start(move |_| {
        (
            200,
            json!({
                "events": [reset_event(added_for_response.clone())],
                "cursor": 11,
                "hasMore": false,
                "reset": false,
                "governed": true,
                "policyRevision": 2,
                "requests": [],
                "presence": []
            }),
        )
    })
    .await;
    let (_host, _replaced) = TestHost::install(None);
    f.connect(&server.origin);

    pull(&f.owner, &mut f.db, &f.id, "Reset test")
        .await
        .unwrap();
    assert_eq!(f.staged_count(), 0);
    assert!(f.reset_state().is_null());
    assert_eq!(f.cursor(), 11);
    let mut expected = vec![
        old["resourceId"].as_str().unwrap().to_owned(),
        added["resourceId"].as_str().unwrap().to_owned(),
    ];
    expected.sort();
    assert_eq!(f.cached_ids(), expected);
}

#[tokio::test(flavor = "current_thread")]
async fn standalone_pull_returns_its_position_and_revalidates_checkout_before_acknowledging() {
    let mut f = Fixture::new();
    let old = resource(&f.id, 1, "old");
    db::upsert(
        &f.db,
        "resources",
        old["resourceId"].as_str().unwrap(),
        &f.id,
        &old,
    )
    .unwrap();
    f.set_position(5, 1);
    let snapshot = sorted(vec![
        resource(&f.id, 1, "a"),
        resource(&f.id, 1, "b"),
        resource(&f.id, 1, "c"),
        resource(&f.id, 1, "d"),
    ]);
    let page_snapshot = snapshot.clone();
    let server = PullServer::start(move |route| {
        let cursor = query_param(route, "resetCursor");
        (
            200,
            reset_reply(&page_snapshot, cursor.as_deref(), 2, 2, 100, false),
        )
    })
    .await;
    let (host, _replaced) = TestHost::install(Some(f.id.as_str()));
    f.connect(&server.origin);

    // Page 1 fetch, page 2 fetch, then the check before applying.
    host.fail_on(3);
    let error = pull(&f.owner, &mut f.db, &f.id, "Reset test")
        .await
        .unwrap_err();
    assert_eq!(error, crate::host::CHECKOUT_CHANGED);
    assert_eq!(f.cursor(), 5);
    assert_eq!(f.policy_revision(), json!(1));
    assert_eq!(f.staged_count(), 4);
    assert_eq!(
        f.cached_ids(),
        vec![old["resourceId"].as_str().unwrap().to_owned()]
    );

    host.fail_on(0);
    let position = pull(&f.owner, &mut f.db, &f.id, "Reset test")
        .await
        .unwrap()
        .expect("standalone pull must defer acknowledging its position");
    assert_eq!(position.cursor, 100);
    assert_eq!(position.policy_revision, json!(2));
    assert_eq!(
        f.cursor(),
        5,
        "cursor stays unacknowledged until the checkout is verified later"
    );
    assert_eq!(f.policy_revision(), json!(1));
    assert_eq!(f.staged_count(), 0);
    assert!(f.reset_state().is_null());
    let mut expected: Vec<String> = snapshot
        .iter()
        .map(|resource| resource["resourceId"].as_str().unwrap().to_owned())
        .collect();
    expected.sort();
    assert_eq!(f.cached_ids(), expected);
    assert!(host.checks() >= 5);

    // The caller acknowledges only after materialization and checkout checks.
    position.save(&f.db, &f.id).unwrap();
    assert_eq!(f.cursor(), 100);
    assert_eq!(f.policy_revision(), json!(2));
}

#[tokio::test(flavor = "current_thread")]
async fn an_empty_filtered_reset_page_resumes_from_its_cursor_instead_of_restarting() {
    let mut f = Fixture::new();
    let old = resource(&f.id, 1, "old");
    db::upsert(
        &f.db,
        "resources",
        old["resourceId"].as_str().unwrap(),
        &f.id,
        &old,
    )
    .unwrap();
    f.set_position(5, 1);
    let cursor = "1:00000000-0000-4000-8000-000000000001";
    let mut visible = resource(&f.id, 1, "visible");
    visible["resourceId"] = json!("ffffffff-ffff-4fff-8fff-ffffffffffff");
    let visible_for_response = visible.clone();
    let mut requests = 0;
    let server = PullServer::start(move |route| {
        requests += 1;
        let body = if requests == 1 {
            json!({
                "events": [],
                "cursor": 100,
                "hasMore": true,
                "reset": true,
                "governed": true,
                "policyRevision": 2,
                "resetCursor": cursor,
                "requests": [],
                "presence": [],
                "heldMemoryIds": []
            })
        } else {
            assert!(route.contains(&format!("resetCursor={cursor}")));
            json!({
                "events": [reset_event(visible_for_response.clone())],
                "cursor": 100,
                "hasMore": false,
                "reset": true,
                "governed": true,
                "policyRevision": 2,
                "requests": [],
                "presence": [],
                "heldMemoryIds": []
            })
        };
        (200, body)
    })
    .await;
    let (_host, _replaced) = TestHost::install(None);
    f.connect(&server.origin);

    pull(&f.owner, &mut f.db, &f.id, "Reset test")
        .await
        .unwrap();
    let routes = server.routes();
    assert_eq!(routes.len(), 2, "{routes:?}");
    assert!(!routes[0].contains("resetCursor="));
    assert!(routes[1].contains(&format!("resetCursor={cursor}")));
    assert_eq!(f.staged_count(), 0);
    assert!(f.reset_state().is_null());
    assert_eq!(f.cursor(), 100);
    assert_eq!(f.policy_revision(), json!(2));
    assert_eq!(
        f.cached_ids(),
        vec![visible["resourceId"].as_str().unwrap().to_owned()]
    );
}

#[tokio::test(flavor = "current_thread")]
async fn a_larger_final_page_keeps_the_pages_staged_before_it() {
    let mut f = Fixture::new();
    f.set_position(5, 1);
    let snapshot = sorted(
        (0..203)
            .map(|index| resource(&f.id, 1, &format!("item-{index}")))
            .collect(),
    );
    let page_snapshot = snapshot.clone();
    let server = PullServer::start(move |route| {
        let cursor = query_param(route, "resetCursor");
        // The service owns the page size, so a later page can hold over 200.
        let page_size = if cursor.is_some() { 500 } else { 2 };
        (
            200,
            reset_reply(&page_snapshot, cursor.as_deref(), page_size, 2, 100, false),
        )
    })
    .await;
    let (_host, _replaced) = TestHost::install(None);
    f.connect(&server.origin);

    pull(&f.owner, &mut f.db, &f.id, "Reset test")
        .await
        .unwrap();
    assert_eq!(server.routes().len(), 2);
    assert_eq!(f.cached_ids().len(), snapshot.len());
}

#[test]
fn removing_or_detaching_a_project_clears_its_staged_reset() {
    use crate::governance::DetachProject;

    for detach in [false, true] {
        let f = Fixture::new();
        f.stage(&[reset_event(resource(&f.id, 1, "staged"))]);
        f.set_reset_state(&json!({"cursor": "1:staged", "policyRevision": 2}));
        if detach {
            f.db.detach_project(&f.id).unwrap();
        } else {
            crate::projects::remove_local(&f.db, &f.id).unwrap();
        }
        assert_eq!(f.staged_count(), 0);
        assert!(f.reset_state().is_null());
    }
}

#[tokio::test(flavor = "current_thread")]
async fn a_resource_changed_between_pages_replaces_its_staged_row() {
    let mut f = Fixture::new();
    f.set_position(5, 1);
    let snapshot = sorted(vec![
        resource(&f.id, 1, "a"),
        resource(&f.id, 1, "b"),
        resource(&f.id, 1, "c"),
    ]);
    let changed_id = snapshot[0]["resourceId"].clone();
    let mut page_snapshot = snapshot.clone();
    let mut requests = 0;
    let server = PullServer::start(move |route| {
        requests += 1;
        if requests == 2 {
            page_snapshot[0]["revision"] = json!(2);
            page_snapshot[0]["title"] = json!("changed");
            page_snapshot = sorted(page_snapshot.clone());
        }
        let cursor = query_param(route, "resetCursor");
        (
            200,
            reset_reply(&page_snapshot, cursor.as_deref(), 2, 2, 100, false),
        )
    })
    .await;
    let (_host, _replaced) = TestHost::install(None);
    f.connect(&server.origin);

    pull(&f.owner, &mut f.db, &f.id, "Reset test")
        .await
        .unwrap();
    assert_eq!(server.routes().len(), 2);
    assert_eq!(f.cached_ids().len(), snapshot.len());
    let cached = db::rows(
        &f.db,
        "SELECT value FROM resources WHERE id=?",
        &[&changed_id.as_str()],
    )
    .unwrap();
    assert_eq!(cached[0]["revision"], 2);
    assert_eq!(cached[0]["title"], "changed");
}
