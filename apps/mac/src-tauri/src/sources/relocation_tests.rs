use super::*;
use crate::{governance, packages, session_forks, skill_reconciliation, tests::Fixture};

const REMOTE: &str = "https://github.com/example/repository.git";

fn verified(root: &Path) -> Value {
    fs::create_dir_all(root.join(".git")).unwrap();
    fs::write(
        root.join(".git/config"),
        format!("[remote \"origin\"]\n url = {REMOTE}\n"),
    )
    .unwrap();
    json!({
        "id": Uuid::new_v4().to_string(), "path": root, "folderIdentity": indexer::folder_identity(root).unwrap(),
        "repositoryIdentity": true, "verifiedRepositoryCheckout": {
            "remoteKey": key_for_remote(REMOTE).unwrap(), "gitIdentity": github_checkout_identity(root).unwrap()
        }
    })
}

fn project(f: &Fixture, sources: Value) -> Value {
    let id = f.project["id"].as_str().unwrap();
    let p = json!({"id":id,"governed":true,"sources":sources});
    db::upsert(&f.db, "projects", id, id, &p).unwrap();
    p
}

fn handoff(f: &Fixture, p: &Value) -> PathBuf {
    let resource = json!({"projectId":p["id"],"sourceId":p["sources"][0]["id"],"resourceId":"parent","revision":1});
    let path = f.root.join(".orka/handoffs/continuation.md");
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, "Shared").unwrap();
    let sources = native::record_handoff(&f.db, p, &resource, &path, &[json!("decision")]).unwrap();
    session_forks::handoff(&f.db, &resource, "claude", "cli", &path, &sources).unwrap();
    path
}

#[test]
fn moved_handoffs_preserve_both_transcripts_and_revoke_only_the_verified_copy() {
    let mut f = Fixture::new();
    let p = project(&f, json!([verified(&f.root)]));
    let id = p["id"].as_str().unwrap();
    let old = handoff(&f, &p);
    fs::write(&old, "Local edit").unwrap();
    let moved = f.root.with_file_name("relocated");
    fs::rename(&f.root, &moved).unwrap();
    reconcile(&mut f.db).unwrap();
    let current = governance::project(&f.db, id).unwrap();
    assert_eq!(current["sources"][0]["path"], json!(moved));
    let live = moved.join(old.strip_prefix(&f.root).unwrap());
    let view = &views(&current)[0];
    for (session, path) in [("prior", &old), ("new", &live)] {
        let records = [json!({"prompt":path})];
        native::bind_handoff(&f.db, id, session, &records).unwrap();
        assert_eq!(
            native::session_sources(&f.db, id, session).unwrap(),
            json!(["parent", "decision"])
        );
        let origin = session_forks::handoff_origin(&f.db, view, "claude", &records)
            .unwrap()
            .unwrap();
        assert_eq!(origin["parentId"], "parent");
        let mut r = json!({"resourceId":session});
        session_forks::inherit_handoff_sources(&f.db, view, &mut r, &records).unwrap();
        assert_eq!(r["contextSources"], json!(["parent", "decision"]));
    }
    fs::create_dir_all(old.parent().unwrap()).unwrap();
    fs::write(&old, "Unrelated").unwrap();
    governance::reset(&f.db, id, &json!([])).unwrap();
    assert!(!live.exists());
    assert_eq!(fs::read(&old).unwrap(), b"Unrelated");
    let drafts = db::rows(&f.db, "SELECT value FROM drafts WHERE project=?", &[&id]).unwrap();
    assert_eq!(drafts.len(), 1);
    assert_eq!(
        drafts[0]["resource"]["files"][0]["hash"],
        db::digest(b"Local edit")
    );
    assert_eq!(
        drafts[0]["resource"]["contextSources"],
        json!(["parent", "decision"])
    );
}

#[test]
fn moved_keep_local_uses_rebased_guards_with_or_without_an_installed_base() {
    let mut f = Fixture::new();
    let p = project(&f, json!([verified(&f.root)]));
    let id = p["id"].as_str().unwrap();
    let source = &views(&p)[0];
    for name in ["previous", "first"] {
        let shared = json!({
            "resourceId": name, "sourceId":source["sourceId"], "projectId":id,
            "kind":"skill","source":"shared","logicalPath":name,"revision":2,
            "files":[{"path":"SKILL.md","hash":db::blob(b"Shared").unwrap(),"size":6,"executable":false}],
            "deleted":false,"access":{"mode":"read"}
        });
        db::upsert(&f.db, "resources", name, id, &shared).unwrap();
        let path = f.root.join(".agents/skills").join(name);
        fs::create_dir_all(&path).unwrap();
        fs::write(path.join("SKILL.md"), "Private").unwrap();
        let mut binding = governance::installation_binding(&f.db, &shared, source).unwrap();
        if name == "previous" {
            binding["base"] = shared.clone();
            binding["base"]["revision"] = json!(1);
            db::upsert(&f.db, "bindings", name, id, &binding).unwrap();
        }
        let preview = governance::install_preview(&f.db, name).unwrap();
        assert_eq!(preview["dirty"], true);
        skill_reconciliation::keep(&f.db, source, &shared, binding, &preview).unwrap();
    }
    let moved = f.root.with_file_name("renamed");
    fs::rename(&f.root, &moved).unwrap();
    reconcile(&mut f.db).unwrap();
    let current = governance::project(&f.db, id).unwrap();
    assert_eq!(current["sources"][0]["path"], json!(moved));
    for name in ["previous", "first"] {
        let shared = governance::resource(&f.db, name).unwrap();
        let binding = indexer::binding(&f.db, name).unwrap();
        let path = moved.join(".agents/skills").join(name);
        let copies = || [(&path, json!(packages::directory(&path).unwrap()))];
        assert!(skill_reconciliation::kept(&binding, &shared, &copies()));
        sync::materialize(&f.db, &current, &shared).unwrap();
        assert_eq!(indexer::binding(&f.db, name).unwrap(), binding);
        assert_eq!(fs::read(path.join("SKILL.md")).unwrap(), b"Private");
        fs::write(path.join("SKILL.md"), "New edit").unwrap();
        assert!(!skill_reconciliation::kept(&binding, &shared, &copies()));
    }
}

#[test]
fn private_checkout_still_requires_the_saved_git_proof() {
    let mut f = Fixture::new();
    let p = project(&f, json!([verified(&f.root)]));
    let id = p["id"].as_str().unwrap();
    let moved = f.root.with_file_name("other");
    fs::rename(&f.root, &moved).unwrap();
    fs::write(
        moved.join(".git/config"),
        "[remote \"origin\"]\n url = https://github.com/example/different.git\n",
    )
    .unwrap();
    reconcile(&mut f.db).unwrap();
    assert_eq!(
        governance::project(&f.db, id).unwrap()["sources"],
        p["sources"]
    );
    fs::rename(moved.join(".git"), moved.join("original")).unwrap();
    verified(&moved);
    reconcile(&mut f.db).unwrap();
    assert_eq!(
        governance::project(&f.db, id).unwrap()["sources"],
        p["sources"]
    );
}

#[test]
fn unsafe_handoff_rolls_back_its_source_without_stalling_another_move() {
    let mut f = Fixture::new();
    let other = f.root.with_file_name("other");
    let p = project(&f, json!([verified(&f.root), verified(&other)]));
    let id = p["id"].as_str().unwrap();
    let old = handoff(&f, &p);
    let binding =
        json!({"base":{"sourceId":p["sources"][0]["id"]},"paths":[f.root.join("AGENTS.md")]});
    db::upsert(&f.db, "bindings", "item", id, &binding).unwrap();
    let moved = f.root.with_file_name("moved");
    let second = other.with_file_name("second");
    fs::rename(&f.root, &moved).unwrap();
    fs::rename(&other, &second).unwrap();
    let live = moved.join(old.strip_prefix(&f.root).unwrap());
    let untouched = moved.with_file_name("outside");
    fs::rename(&live, &untouched).unwrap();
    std::os::unix::fs::symlink(&untouched, &live).unwrap();
    reconcile(&mut f.db).unwrap();
    let current = governance::project(&f.db, id).unwrap();
    assert_eq!(current["sources"][0], p["sources"][0]);
    assert_eq!(current["sources"][1]["path"], json!(second));
    assert_eq!(indexer::binding(&f.db, "item").unwrap(), binding);
    assert_eq!(fs::read(&untouched).unwrap(), b"Shared");
    fs::remove_file(&live).unwrap();
    fs::rename(&untouched, &live).unwrap();
    let key = format!(
        "sessionForkHandoff:{}",
        db::digest(live.as_os_str().as_bytes())
    );
    let foreign = json!({"projectId":"unrelated","path":live});
    db::set(&f.db, &key, &foreign).unwrap();
    reconcile(&mut f.db).unwrap();
    assert_eq!(governance::project(&f.db, id).unwrap(), current);
    assert_eq!(db::get(&f.db, &key).unwrap(), foreign);
    assert_eq!(indexer::binding(&f.db, "item").unwrap(), binding);
}
