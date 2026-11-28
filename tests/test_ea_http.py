import pytest
from curl_cffi.requests import exceptions as cffi_errors
from fc_clubs_api.exceptions import FC27ConnectionError, FC27HTTPError, FC27ResponseError

import sync_to_sheets
from pandametrics import ea_http


class Reply:
    def __init__(self, status=200, text="[]"):
        self.status_code = status
        self.text = text


def fetch(reply=None, error=None, **overrides):
    calls = []

    def get(url, **kwargs):
        calls.append((url, kwargs))
        if error:
            raise error
        return reply

    params = {"platform": "common-gen5", "clubIds": "454058"}
    params.update(overrides)
    try:
        return ea_http.request_json("clubs/matches", params, timeout=20, get=get), calls
    except Exception as raised:
        raised.calls = calls
        raise


def test_request_uses_a_browser_fingerprint_and_the_public_endpoint():
    data, calls = fetch(Reply(text='[{"matchId": "1"}]'))
    assert data == [{"matchId": "1"}]
    url, kwargs = calls[0]
    assert url.startswith("https://proclubs.ea.com/api/fc/clubs/matches?")
    assert "clubIds=454058" in url and "platform=common-gen5" in url
    assert kwargs["impersonate"] == "chrome"
    assert kwargs["timeout"] == 20


def test_it_does_not_send_a_user_agent_that_contradicts_the_fingerprint():
    _, calls = fetch(Reply())
    names = {name.lower() for name in calls[0][1]["headers"]}
    assert "user-agent" not in names and "sec-ch-ua" not in names


def test_json_null_becomes_an_empty_list():
    assert fetch(Reply(text="null"))[0] == []


def test_http_errors_use_the_librarys_exception_and_retry_rules():
    with pytest.raises(FC27HTTPError) as blocked:
        fetch(Reply(403, "<HTML>Access Denied</HTML>"))
    assert blocked.value.status_code == 403
    assert not sync_to_sheets.is_transient(blocked.value)  # a block is not retried

    with pytest.raises(FC27HTTPError) as down:
        fetch(Reply(503))
    assert sync_to_sheets.is_transient(down.value)

    with pytest.raises(FC27HTTPError) as limited:
        fetch(Reply(429))
    assert sync_to_sheets.is_transient(limited.value)


def test_network_and_body_errors_use_the_librarys_exceptions():
    for error in (cffi_errors.Timeout("slow"), cffi_errors.ConnectionError("down"), OSError("dns")):
        with pytest.raises(FC27ConnectionError) as raised:
            fetch(error=error)
        assert sync_to_sheets.is_transient(raised.value)

    with pytest.raises(FC27ResponseError) as raised:
        fetch(Reply(200, "<html>not json</html>"))
    assert sync_to_sheets.is_transient(raised.value)


def test_the_client_adds_the_platform_and_uses_the_browser_transport(monkeypatch):
    seen = {}

    def fake(endpoint, params, *, timeout, get=None):
        seen.update(endpoint=endpoint, params=params, timeout=timeout)
        return []

    monkeypatch.setattr(ea_http, "request_json", fake)
    api = ea_http.ChromeFC27API(output="raw", timeout=20)
    api.get_club_matches("454058", match_type="leagueMatch", count=10)
    assert seen["endpoint"] == "clubs/matches"
    assert seen["params"]["platform"] == api.platform
    assert seen["params"]["clubIds"] == "454058" or seen["params"]["clubIds"] == 454058
    assert seen["timeout"] == 20


def test_the_sync_uses_the_browser_transport_by_default():
    assert sync_to_sheets.FC27API is ea_http.ChromeFC27API
