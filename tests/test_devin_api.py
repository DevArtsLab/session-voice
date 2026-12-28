import json

import pytest
from fastapi import HTTPException

import devin.api as devin_api
from core.models import WorkdirAddIn


@pytest.fixture
def api_paths(monkeypatch, tmp_path):
    app_root = tmp_path / "app"
    app_root.mkdir()
    repos = tmp_path / "repos"
    repos.mkdir()
    repo = repos / "repo-a"
    (repo / ".git").mkdir(parents=True)
    (repos / "plain").mkdir()
    outside = tmp_path / "outside" / "deep"
    outside.mkdir(parents=True)
    monkeypatch.setattr(devin_api, "APP_ROOT", app_root)
    monkeypatch.setattr(devin_api, "_repos_root", lambda: repos.resolve())
    monkeypatch.setattr(devin_api, "DEVIN_SESSIONS_FILE", tmp_path / "devin-sessions.json")
    monkeypatch.setattr(devin_api, "DEVIN_WORKDIRS_FILE", tmp_path / "devin-workdirs.json")
    return {"app": app_root, "repos": repos.resolve(), "outside": outside.resolve()}


def test_dirs_lists_child_dirs_with_repo_flags(api_paths):
    listed = devin_api.devin_dirs()

    assert listed["path"] == str(api_paths["repos"])
    assert listed["parent"] == str(api_paths["repos"].parent)
    by_name = {d["name"]: d for d in listed["dirs"]}
    assert by_name["repo-a"]["repo"] is True
    assert by_name["plain"]["repo"] is False

    child = devin_api.devin_dirs(str(api_paths["repos"] / "repo-a"))
    assert child["path"] == str(api_paths["repos"] / "repo-a")
    assert child["parent"] == str(api_paths["repos"])


def test_dirs_rejects_missing_directory(api_paths, tmp_path):
    with pytest.raises(HTTPException) as exc:
        devin_api.devin_dirs(str(tmp_path / "missing"))

    assert exc.value.status_code == 400


def test_workdir_add_remembers_custom_folder_and_workdirs_includes_it(api_paths):
    target = api_paths["outside"]
    added = devin_api.devin_workdir_add(WorkdirAddIn(path=str(target)))

    assert added["path"] == str(target)
    assert added["repo"] is False
    assert added["voiceCode"] is False

    workdirs_file = api_paths["repos"].parent / "devin-workdirs.json"
    assert json.loads(workdirs_file.read_text()) == [str(target)]

    paths = {d["path"] for d in devin_api.devin_workdirs()}
    assert str(target) in paths
    assert str(api_paths["repos"] / "plain") not in paths


def test_workdirs_include_saved_session_outside_repos_root(api_paths):
    target = api_paths["outside"]
    sessions_file = api_paths["repos"].parent / "devin-sessions.json"
    sessions_file.write_text(json.dumps({str(target): {"sessionId": "saved-1"}}))

    by_path = {d["path"]: d for d in devin_api.devin_workdirs()}

    assert by_path[str(target)]["sessionId"] == "saved-1"
