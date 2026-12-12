"""Run with Python Playwright and Chromium. No external requests or real payments."""
from pathlib import Path
from shutil import which
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright

WWW = Path(__file__).resolve().parents[1] / 'www'


def local_assets(route):
    url = urlparse(route.request.url)
    path = (WWW / url.path.lstrip('/')).resolve()
    if url.hostname == 'localhost' and WWW in path.parents and path.is_file():
        route.fulfill(path=path)
    else:
        route.abort()


def check(browser, kind, width, height):
    page = browser.new_page(viewport=dict(width=width, height=height),
                            is_mobile=width < 700, has_touch=True)
    page.route('**/*', local_assets)
    page.add_init_script("localStorage.setItem('fc.onboarding.done','true')")
    page.goto('http://localhost/index.html')
    page.wait_for_selector('#app .tab', state='attached', timeout=5000)
    page.evaluate("""kind => {
        FC.storage.set('onboarding.done', true);
        closeModal();
        S.docs.demo = {id:'demo', name:'Test', price:2200, cur:'SYP', until:Date.now()};
        const card = kind === 'net' ? netCard : elecCard;
        document.querySelector('#app').innerHTML = '<div style="height:1100px"></div>' +
          card(S.docs.demo) + '<div style="height:1200px"></div>';
        scrollTo(0, 950);
    }""", kind)
    start = page.evaluate('scrollY')
    assert start > 0
    page.locator('[data-netpay]' if kind == 'net' else '[data-elecread]').tap(timeout=3000)
    form = page.locator('.payment-form')
    box = form.bounding_box()
    assert form.evaluate('e => e.scrollHeight <= e.clientHeight+1 && e.scrollWidth <= e.clientWidth+1')
    assert box['y'] >= 0 and box['y'] + box['height'] <= height + 1
    page.mouse.move(30, 50)
    page.mouse.wheel(0, 400)
    page.wait_for_timeout(200)
    assert page.evaluate('scrollY') == start
    page.locator('#np-m' if kind == 'net' else '#er-v').fill('2')
    if kind == 'net':
        assert page.locator('#np-a').input_value() == '4400'
    page.set_viewport_size(dict(width=width, height=310))
    page.locator('#np-n' if kind == 'net' else '#er-n').fill('test')
    action = page.locator('#m-ok').bounding_box()
    assert 0 <= action['y'] <= 311 - action['height']
    page.locator('.mbtns [data-act=mclose]').tap()
    assert not page.locator('#modal').count() and page.evaluate('scrollY') == start
    page.mouse.wheel(0, 200)
    page.wait_for_function('y => scrollY > y', arg=start, timeout=2000)
    page.close()
    print(kind, width, height, 'OK', flush=True)


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=which('chromium'))
        for kind in ('net', 'elec'):
            for width, height in [(393, 800), (320, 568), (591, 1280), (1366, 768)]:
                check(browser, kind, width, height)
        browser.close()
