import os
import shutil
import subprocess
from playwright.sync_api import sync_playwright

server = subprocess.Popen(["node", "--input-type=module", "-e", "import {buildApp} from './src/app.js';buildApp({adminOrigin:'https://admin.test',clientOrigin:'https://client.test'}).listen(0,'127.0.0.1',function(){console.log(this.address().port)})"],stdout=subprocess.PIPE,text=True)
try:
    port = int(server.stdout.readline())
    with sync_playwright() as api:
        browser = api.chromium.launch(executable_path=shutil.which("google-chrome"),args=["--no-sandbox"])
        for width in (375,768,1440):
            page=browser.new_page(viewport={"width":width,"height":800})
            errors=[]
            page.on("pageerror",lambda e:errors.append(str(e)))
            for path in ("/","/admin"):
                endpoint = "/api/v1/admin/analytics" if path == "/admin" else "/api/v1/client/parts"
                with page.expect_response(lambda r: r.url.endswith(endpoint)) as protected:
                    page.goto(f"http://127.0.0.1:{port}"+path,wait_until="domcontentloaded")
                assert protected.value.status == 401
                assert page.locator("#gate").is_visible()
                assert not page.locator("#private").is_visible()
                assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
                page.select_option("#language","en")
                assert page.locator("html").get_attribute("lang")=="en"
            assert not errors,errors
            page.close()
        browser.close()
finally:
    server.terminate()
    server.wait()
