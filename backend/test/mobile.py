import base64
import json
import shutil
import subprocess
import time
import re
from playwright.sync_api import sync_playwright, expect

server = subprocess.Popen(["node", "--input-type=module", "-e", "import {buildApp} from './src/app.js';buildApp({adminOrigin:'https://admin.test',clientOrigin:'https://client.test'}).listen(0,'127.0.0.1',function(){console.log(this.address().port)})"],stdout=subprocess.PIPE,text=True)
try:
    port = int(server.stdout.readline())
    with sync_playwright() as api:
        browser = api.chromium.launch(executable_path=shutil.which("google-chrome") or shutil.which("chromium"),args=["--no-sandbox"])
        for width in (375,768,1440):
            page=browser.new_page(service_workers="block", viewport={"width":width,"height":800})
            errors=[]
            page.on("pageerror",lambda e:errors.append(str(e)))
            for path in ("/","/admin"):
                endpoint = "/api/v1/admin/analytics" if path == "/admin" else "/api/v1/client/session"
                with page.expect_response(lambda r: r.url.endswith(endpoint)) as protected:
                    page.goto(f"http://127.0.0.1:{port}"+path,wait_until="domcontentloaded")
                assert protected.value.status == 401
                assert page.locator("#gate").is_visible()
                assert not page.locator("#private").is_visible()
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
                if path == "/admin" and page.locator("#language").count():
                    page.select_option("#language","en")
            received = []
            def activation(route):
                received.append(route.request.post_data_json)
                route.fulfill(status=401, content_type="application/json", body="{}")
            page.route("**/api/v1/client/auth/login", activation)
            fixture_link = "a" * 43
            for suffix in ("", "%20Key:%200042", "Key:0042"):
                page.goto(f"http://127.0.0.1:{port}/#access={fixture_link}{suffix}")
                expect(page).to_have_url(re.compile(r"/$"))
                page.locator("#key").fill("0042")
                with page.expect_response(lambda r: r.url.endswith("/auth/login")):
                    page.get_by_role("button", name="Sign in /").click()
                assert received[-1] == {"key":"0042","access":fixture_link}
                assert "#" not in page.url
            page.goto(f"http://127.0.0.1:{port}/#access=truncated")
            expect(page.locator("#status")).to_contain_text("incomplete")
            page.unroute("**/api/v1/client/auth/login")
            survey = {"fields":[{"name":"reported_shifted","type":"checkbox","label":"Reported shifted"},{"name":"support_status","type":"select","label":"Support status","options":["Supporter","Neutral","Opposed"]},{"name":"notes","type":"textarea","label":"Notes"}],"history":[]}
            pending_pages = []
            revision = "fixture-import"
            searches = []
            fixture_row = {"id":"0123456789abcdef01234567","part_no":2,"sr_no":12,"name_en":"Fixture","relation_name_en":"Relative fixture","section":"Shanti Colony","address":"Cedar Road","house_no":"18A"}
            def directory(route):
                endpoint = route.request.url.split("/api/v1/client/")[-1]
                part = {"part_no": 2, "polling_station_name": "Fixture", "total_voters": 1}
                data = {}
                if endpoint == "directory/meta?cache=sealed-v1":
                    data = {"client_id":"fixture", "survey_enabled":True, "client_name":"Fixture", "parts":[part], "voters":1,
                            "cache":{"revision":revision,"key":base64.b64encode(bytes(range(32))).decode()},
                            "expires_at":"2099-01-01", "version":1, "banner":width!=375}
                elif endpoint == "media/banner":
                    route.fulfill(content_type="image/png",body=base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII="))
                    return
                elif "/survey?client=fixture" in endpoint:
                    if route.request.method == "POST":
                        body = route.request.post_data_json
                        assert body["submission_id"] and body["voluntary"]
                        survey["history"].append({"answers":body["answers"],"created_at":"2026-12-26T00:00:00Z"})
                    data = survey
                elif endpoint == "directory/search":
                    query = route.request.post_data_json
                    searches.append(query)
                    data = {"items":[] if "missing" in query.get("query","") else [fixture_row],"next":None}
                elif endpoint == "directory/filters":
                    data = {"sections":["Shanti Colony"],"ages":[]}
                elif endpoint.startswith("directory?limit=2000"):
                    pending_pages.append(route)
                    return
                route.fulfill(status=200,content_type="application/json",body=json.dumps(data))
            def take_page():
                # Playwright can emit the request event just before its route callback runs.
                deadline = time.monotonic() + 5
                while not pending_pages and time.monotonic() < deadline:
                    page.wait_for_timeout(10)
                assert pending_pages, "Directory request did not reach the controlled route"
                return pending_pages.pop()
            def release_page():
                data = {"items":[{"id":"0123456789abcdef01234567","part_no":2,"sr_no":12,"name_en":"Fixture","relation_name_en":"Relative fixture","section":"Shanti Colony","address":"Cedar Road","house_no":"18A"}],"next":None}
                take_page().fulfill(status=200,content_type="application/json",body=json.dumps(data))
            page.route("**/api/v1/client/**",directory)
            page.goto(f"http://127.0.0.1:{port}/#access={fixture_link}")
            page.locator("#key").fill("0042")
            page.get_by_role("button",name="Sign in /").click()
            expect(page.locator("#gate")).to_be_hidden()
            expect(page.locator("#dash-total")).to_have_text("1")
            expect(page.locator("#directory-activity")).to_be_hidden()
            assert not searches and not pending_pages, "Dashboard requested voter records"
            page.locator("#workspace-nav [data-go=search]").click()
            expect(page.locator(".voter-card")).to_have_count(1)
            page.locator("#query").fill("shanti")
            expect(page.locator('#results')).to_have_attribute('aria-busy','false')
            assert any(q["query"]=="shanti" for q in searches)
            assert not pending_pages, "Online search fetched the offline roll"
            page.locator("#query").fill("")
            page.locator("#workspace-nav [data-go=home]").click()
            page.locator("#quick-settings").click()
            with page.expect_request(lambda r:"/directory?limit=2000" in r.url):
                page.locator("#save-offline").click()
            expect(page.locator("#sync-progress")).to_be_visible()
            if width==375:
                take_page().fulfill(status=503,body="{}")
                expect(page.locator("#sync-retry")).to_be_visible()
                with page.expect_request(lambda r:"/directory?limit=2000" in r.url):
                    page.locator("#sync-retry").click()
            release_page()
            expect(page.locator("#directory-activity")).to_be_hidden()
            assert page.evaluate("document.fonts.check('400 16px \"Font Awesome 7 Free\"')")
            page.locator("#dash-total").wait_for(state="visible")
            assert page.locator("#dash-total").inner_text()=="1"
            expect(page.locator("#site-header #dashboard-banner")).to_be_visible()
            banner=page.locator("#site-header #banner")
            if width==375:
                expect(banner).to_be_hidden()
                expect(page.locator("#banner-fallback")).to_be_visible()
            else:
                expect(banner).to_be_visible()
                expect(page.locator('#banner')).to_be_visible()
            expect(page.locator("#site-header #portal-title")).to_be_hidden()
            for section in ("lists","search","report","home"):
                page.locator(f"#workspace-nav [data-go={section}]").click()
                assert page.locator(f"#view-{section}").is_visible()
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
            page.locator("#workspace-nav [data-go=lists]").click()
            page.locator(".station-row").click()
            assert page.locator("#filter-part").input_value()=="2"
            assert page.locator("#query").is_visible()
            assert not page.locator("#filter-panel").is_visible()
            page.locator("#query").focus()
            assert page.locator("#query").evaluate("e => getComputedStyle(e).outlineStyle === 'none'")
            assert page.locator(".search-bar").evaluate("e => getComputedStyle(e).outlineStyle === 'solid'")
            assert page.locator("#net").is_visible()
            page.locator("#filter-toggle").click()
            assert page.locator("#filter-panel").is_visible()
            page.locator("#filter-toggle").click()
            for term in ("relative", "fixture relative", "Relative Fixture", "colony 18A", "fixture shanti", "cedar road"):
                page.locator("#query").fill(term)
                expect(page.locator(".voter-card")).to_have_count(1)
            page.locator("#query").fill("fixture missing")
            expect(page.locator(".voter-card")).to_have_count(0)
            page.locator("#query").fill("")
            assert page.locator(".relative-name").inner_text().endswith("Relative fixture")
            page.locator(".voter-card__actions button").first.click()
            assert "Relative fixture" in page.locator("#detail-dialog .relative-row").inner_text()
            assert page.locator("#detail-dialog .dialog-foot").evaluate("""e => {
              const foot = e.getBoundingClientRect(), box = e.parentElement.getBoundingClientRect();
              return foot.bottom <= box.bottom && foot.bottom <= innerHeight &&
                [...e.children].every(b => b.getBoundingClientRect().bottom <= foot.bottom);
            }""")
            page.locator("#show-survey").click()
            panel = page.locator(".survey-panel")
            panel.get_by_label("Neutral",exact=True).check()
            panel.get_by_role("button",name="Clear choice").click()
            panel.get_by_text("More details",exact=False).click()
            panel.get_by_label("Notes",exact=True).fill("Voluntary fixture")
            panel.get_by_label("Reported shifted", exact=False).check()
            panel.get_by_label("The voter voluntarily", exact=False).check()
            page.context.set_offline(True)
            panel.get_by_role("button", name="Save survey", exact=False).click()
            expect(panel.get_by_role("status")).to_contain_text("Saved on this device")
            page.context.set_offline(False)
            page.locator("#detail-dialog [data-close]").first.click()
            page.locator(".voter-card__actions button").first.click()
            page.locator("#show-survey").click()
            expect(panel.get_by_role("status")).to_contain_text("Draft saved")
            assert panel.get_by_label("Reported shifted", exact=False).is_checked()
            panel.get_by_label("The voter voluntarily", exact=False).check()
            panel.get_by_role("button", name="Save survey", exact=False).click()
            expect(panel.get_by_role("status")).to_contain_text("Saved to server")
            assert survey["history"][0]["answers"]["reported_shifted"]
            assert survey["history"][0]["answers"]=={"reported_shifted":True,"notes":"Voluntary fixture"}
            panel.get_by_label("The voter voluntarily",exact=False).check()
            panel.get_by_role("button",name="Save survey",exact=False).click()
            expect(panel.get_by_role("status")).to_contain_text("Saved to server")
            assert len(survey["history"])==2 and survey["history"][1]["answers"]=={}
            page.locator("#detail-slip").click()
            assert "Relative fixture" in page.locator("#slip-preview .relative-row").inner_text()
            assert page.locator("#slip-dialog").evaluate("e => e.offsetWidth === innerWidth && Math.abs(e.offsetHeight - innerHeight) <= 1")
            with page.expect_download() as png:
                page.locator("#slip-download").click()
            with open(png.value.path(), "rb") as output:
                assert output.read(8) == bytes.fromhex("89504e470d0a1a0a")
            page.locator("#slip-dialog [data-close]").click()
            expect(page.locator("#dashboard-banner")).to_be_visible()
            if width == 375:
                page.locator("#logout").click()
                expect(page.locator("#gate")).to_be_visible()
                assert page.evaluate("readPack().then(pack => pack === null)")
                assert page.evaluate("withStore('readonly', s => s.get('meta')).then(m => m.sealed && m.locked)")
                page.locator("#key").fill("0042")
                page.get_by_role("button",name="Sign in /").click()
                expect(page.locator("#gate")).to_be_hidden()
                expect(page.locator("#dash-total")).to_have_text("1")
                page.locator("#workspace-nav [data-go=search]").click()
                expect(page.locator(".voter-card")).to_have_count(1)
                expect(page.locator("#directory-activity")).to_be_hidden()
                assert not pending_pages, "A verified warm login downloaded voter rows"
                revision = "replacement-with-the-same-count"
                with page.expect_request(lambda r:"/directory/meta" in r.url):
                    page.locator("#refresh-data").click()
                expect(page.locator("#offline-note")).to_contain_text("Settings")
                assert not pending_pages, "Refreshing metadata fetched the full replacement roll"
                expect(page.locator("#directory-activity")).to_be_hidden()
            assert not errors,errors
            page.close()
        browser.close()
finally:
    server.terminate()
    server.wait()
