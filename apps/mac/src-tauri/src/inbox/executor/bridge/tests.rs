use super::super::tests::signed_in;
use super::*;
use crate::{
    test_home::TestHome,
    test_http::{read_request, respond},
};
use tokio::{io::BufReader, net::TcpListener};

#[tokio::test]
async fn bridge_stays_local_restarts_once_and_is_fenced_by_a_trigger_change() {
    let home = TestHome::new(tempfile::tempdir().unwrap());
    let root = home.create_project();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (scope, project) = signed_in(&root, &format!("http://{}", listener.local_addr().unwrap()));
    let scope = Arc::new(scope);
    let id = Uuid::new_v4();
    let agent = Uuid::new_v4();
    let connection = Uuid::new_v4();
    let executor = Uuid::new_v4();
    let (tx, mut rx) = mpsc::channel(4);
    let api = tokio::spawn(async move {
        let mut connected = false;
        let mut key = Value::Null;
        let mut registration = Value::Null;
        let mut accepted = Value::Null;
        let mut polls = HashSet::new();
        loop {
            let mut socket = BufReader::new(listener.accept().await.unwrap().0);
            let (route, request) = read_request(&mut socket).await;
            if route.starts_with("GET ") {
                let mut data = json!({"agentVersion":1,"orchestrationVersion":1,"experimental":true,"bridgeVersion":1,"agents":[]});
                if connected {
                    data["agents"] = json!([{"id":agent,"provider":"grok","environments":[{
                        "id":id,"kind":"cloud","role":"coordinator","mode":"bridge","connectionId":connection
                    }]}]);
                }
                respond(socket, 200, &data).await;
                continue;
            }
            assert_eq!(route, "POST /v2/inbox-workers");
            assert_eq!(request["agentVersion"], 1);
            assert_eq!(request["environmentId"], json!(id));
            for private in ["url", "key", "confirmed", "private-route", "private-key"] {
                assert!(request.get(private).is_none());
            }
            assert!(!request.to_string().contains("private-"));
            let receipt = json!({"ok":true,"id":id});
            match request["action"].as_str().unwrap() {
                "connectAgent" => {
                    if !connected {
                        connected = true;
                        assert!(message_id(&request, "deviceKey").is_ok());
                        key = request["deviceKey"].clone();
                        registration = request;
                        // The service saved the pairing but the reply never reached the Mac.
                        drop(socket);
                        continue;
                    }
                    assert_eq!(request, registration);
                    respond(socket, 200, &receipt).await;
                }
                "grantAgent" => {
                    assert_eq!(request["destinations"], json!(["local"]));
                    assert!(request.get("deviceKey").is_none());
                    respond(socket, 200, &json!({"ok":true,"id":executor})).await;
                }
                "testAgent" => {
                    assert_eq!(request["deviceKey"], key);
                    if accepted.is_null() {
                        accepted = request;
                        drop(socket);
                        continue;
                    }
                    assert_eq!(accepted, request);
                    respond(socket, 200, &receipt).await;
                }
                "pollBridge" => {
                    assert_eq!(request["deviceKey"], key);
                    assert!(polls.insert(message_id(&request, "requestId").unwrap()));
                    // No real endpoint can be invoked by this fixture.
                    respond(socket, 200, &json!({"status":"empty"})).await;
                    tx.send(polls.len()).await.unwrap();
                }
                "pauseAgent" => respond(socket, 200, &receipt).await,
                "reauthorizeAgent" => {
                    assert_eq!(request["mode"], "scheduled");
                    assert!(request.get("deviceKey").is_none());
                    respond(socket, 200, &receipt).await;
                    return;
                }
                other => panic!("unexpected action {other}"),
            }
        }
    });
    let send = |mut input: Value| {
        input["environmentId"] = json!(id);
        if input["requestId"].is_null() {
            input["requestId"] = json!(Uuid::new_v4());
        }
        let scope = scope.clone();
        async move { registry::command(scope, "agent", &input).await }
    };
    let registration = json!({"action":"connectAgent","agentId":agent,"connectionId":connection,
        "provider":"grok","kind":"cloud","mode":"bridge","confirmed":true,"deviceKey":"ignored",
        "requestId":Uuid::new_v4()});
    assert!(send(registration.clone()).await.is_err());
    send(registration).await.unwrap();
    send(json!({"action":"grantAgent","executorId":executor,"projectId":project,"destinations":["local"]})).await.unwrap();
    assert_eq!(view(&scope, id).unwrap().unwrap()["hasWebhook"], false);
    let mut test = json!({"action":"testAgent","mode":"webhook","confirmed":true,
        "url":"https://api2.cursor.sh/automations/webhook/private-route","key":"private-key"});
    assert!(send(test.clone()).await.is_err());
    test["mode"] = json!("bridge");
    test["confirmed"] = json!(false);
    assert!(send(test.clone()).await.is_err());
    test["confirmed"] = json!(true);
    test["requestId"] = json!(Uuid::new_v4());
    let original = Bridge::read(&scope, id).unwrap().unwrap();
    crate::test_support::fail_next_credential_write(format!("inbox-bridge-{}-", scope.profile));
    assert!(send(test.clone()).await.unwrap_err().contains("Keychain"));
    assert_eq!(
        Bridge::read(&scope, id).unwrap().unwrap().generation,
        original.generation
    );
    // The service accepted a challenge but the Mac quit before learning the result.
    assert!(send(test.clone()).await.is_err());
    disconnect();
    let staged = Bridge::read(&scope, id).unwrap().unwrap();
    let pending = staged.pending.unwrap();
    assert!(!staged.enabled && staged.trigger.is_none());
    assert_eq!(pending.request, message_id(&test, "requestId").unwrap());
    assert!(Trigger::load(&scope, pending.slot).await.is_ok());
    resume(scope.clone());
    assert_eq!(
        tokio::time::timeout(Duration::from_secs(4), rx.recv())
            .await
            .unwrap(),
        Some(1)
    );
    disconnect();
    let mut bridge = Bridge::read(&scope, id).unwrap().unwrap();
    let slot = bridge.trigger.unwrap();
    assert_eq!(slot, pending.slot);
    assert!(bridge.pending.is_none() && bridge.enabled);
    send(test).await.unwrap();
    assert_eq!(
        Bridge::read(&scope, id).unwrap().unwrap().trigger,
        Some(slot)
    );
    let secret = bridge.key(&scope, false).await.unwrap();
    assert!(Trigger::load(&scope, slot).await.is_ok());
    let view = registry::command(scope.clone(), "agents", &json!({}))
        .await
        .unwrap();
    assert_eq!(
        view["localEnvironments"],
        json!([{"id":id,"bridge":true,"hasWebhook":true}])
    );
    for data in [view, json!(bridge)] {
        assert!(!data.to_string().contains("private-"));
        assert!(!data.to_string().contains(&secret.to_string()));
    }
    let wake = json!({"status":"deliver","eventId":Uuid::new_v4(),"body":"ignored"});
    assert!(bridge.claim(&scope, &wake).unwrap().is_some());
    let mut restarted = Bridge::read(&scope, id).unwrap().unwrap();
    assert!(restarted.claim(&scope, &wake).is_err());
    resume(scope.clone());
    resume(scope.clone());
    assert_eq!(
        tokio::time::timeout(Duration::from_secs(4), rx.recv())
            .await
            .unwrap(),
        Some(2)
    );
    send(json!({"action":"pauseAgent"})).await.unwrap();
    assert!(bridge.check(&scope).is_err());
    assert!(bridge.replace(&scope, Some(bridge.generation)).is_err());
    send(json!({"action":"reauthorizeAgent","mode":"scheduled","connectionId":connection,"confirmed":true})).await.unwrap();
    api.await.unwrap();
    assert!(Trigger::load(&scope, slot).await.is_err());
    assert!(rx.try_recv().is_err());
    db::set(&scope.db().unwrap(), "device", &json!(Uuid::new_v4())).unwrap();
    assert!(Bridge::read(&scope, id).is_err());
}
