"""EA transport that connects the way a browser does.

On 28 Nov 2026 EA's CDN (Akamai) began answering HTTP 403 "Access Denied" to
every request from GitHub's servers that used Python's own TLS stack
(`urllib`, which `fc-clubs-api` uses, and `requests`). The same request with a
Chrome, Firefox or Safari TLS fingerprint returned 200 from the same runner
(tools/ea_probe.py). Headers were not the problem, so this module changes how
the connection is made and leaves the library's endpoints, parameters and
normalisation alone.

It raises the library's own exceptions, so `sync_to_sheets.is_transient` and
the retry rules behave exactly as before.
"""

import json
import urllib.parse

from curl_cffi import requests as cffi_requests
from fc_clubs_api import FC27API
from fc_clubs_api.exceptions import FC27ConnectionError, FC27HTTPError, FC27ResponseError

BASE_URL = "https://proclubs.ea.com/api/fc"

# curl_cffi sends a matching user-agent and client hints for this browser.
# Adding the library's fixed Chrome 141 values would contradict that profile.
IMPERSONATE = "chrome"

HEADERS = {
    "accept": "application/json",
    "accept-language": "en-US,en;q=0.9",
    "sec-fetch-site": "same-origin",
}


def build_url(endpoint, params):
    return f"{BASE_URL}/{endpoint.strip('/')}?{urllib.parse.urlencode(params)}"


def request_json(endpoint, params, *, timeout, get=None):
    """GET an EA endpoint and return its decoded JSON, like fc_clubs_api._http.request_json."""
    url = build_url(endpoint, params)
    send = get or cffi_requests.get
    try:
        response = send(url, headers=dict(HEADERS), impersonate=IMPERSONATE, timeout=timeout)
    except OSError as error:  # curl_cffi's errors (timeouts, DNS, TLS) are OSErrors
        raise FC27ConnectionError(f"Could not reach EA ({type(error).__name__}) for {url}", url) from None

    if response.status_code >= 400:
        raise FC27HTTPError(response.status_code, url)

    try:
        data = json.loads(response.text)
    except json.JSONDecodeError:
        raise FC27ResponseError(f"EA did not send JSON for {url}", url) from None

    # EA sometimes sends JSON null instead of [].
    return [] if data is None else data


class ChromeFC27API(FC27API):
    """FC27API whose requests use a browser TLS fingerprint."""

    def get_json(self, endpoint, params=None):
        query = {"platform": self.platform}
        query.update(params or {})
        return request_json(endpoint, query, timeout=self.timeout)
