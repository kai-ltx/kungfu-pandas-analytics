"""Diagnostic: which request styles does EA accept from this machine?

Read-only. Makes a few GET requests to the public EA club-matches endpoint and
prints the status code plus the first part of any error body. It uses no
secrets and never prints headers that carry credentials, because the output of
a GitHub Actions run on a public repository is public.
"""

import sys
import urllib.error
import urllib.request

from fc_clubs_api._http import HEADERS

CLUB = "454058"
URL = (
    "https://proclubs.ea.com/api/fc/clubs/matches"
    f"?platform=common-gen5&clubIds={CLUB}&matchType=leagueMatch&maxResultCount=10"
)
SHOW_HEADERS = ("server", "content-type", "x-reference-error", "server-timing", "cache-control")


def summarize(label, status, headers, body):
    print(f"[{label}] status={status}")
    shown = {k: v for k, v in headers.items() if k.lower() in SHOW_HEADERS}
    if shown:
        print(f"[{label}] headers={shown}")
    if status != 200 and body:
        snippet = " ".join(body[:400].split())
        print(f"[{label}] body={snippet}")


def urllib_probe():
    request = urllib.request.Request(URL, headers=dict(HEADERS))
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            summarize("urllib+library-headers", response.status, dict(response.headers), "")
    except urllib.error.HTTPError as error:
        body = error.read().decode("utf-8", "replace")
        summarize("urllib+library-headers", error.code, dict(error.headers), body)
    except OSError as error:
        print(f"[urllib+library-headers] connection error: {error}")


def requests_probe():
    import requests

    response = requests.get(URL, headers=dict(HEADERS), timeout=20)
    summarize("requests+library-headers", response.status_code, dict(response.headers), response.text)


def curl_cffi_probe(target):
    try:
        from curl_cffi import requests as cffi
    except ImportError:
        print(f"[curl_cffi:{target}] not installed")
        return
    try:
        response = cffi.get(URL, headers={"accept": "application/json"}, impersonate=target, timeout=20)
        summarize(f"curl_cffi:{target}", response.status_code, dict(response.headers), response.text)
    except Exception as error:  # noqa: BLE001 - diagnostic output only
        print(f"[curl_cffi:{target}] {type(error).__name__}: {str(error)[:160]}")


if __name__ == "__main__":
    urllib_probe()
    requests_probe()
    for target in sys.argv[1:] or ["chrome"]:
        curl_cffi_probe(target)
