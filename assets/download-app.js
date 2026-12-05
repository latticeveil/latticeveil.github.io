/* Shared in-page download sheet.
 *
 * The home page and both readers use this sheet so a download never navigates
 * away from the chapter being read. Android offers two separate choices:
 * the novel reader (working) and the game (coming soon, disabled). iOS gets
 * Home Screen instructions because Apple does not install Android APKs and a
 * website cannot create a Shortcut. The reader's download terms are shown in
 * place by assets/tos-acceptance.js and only then does the APK start.
 */
(function () {
    'use strict';

    var APK_URL = 'downloads/LatticeVeilReader.apk';
    var TOS_SCRIPT = 'assets/tos-acceptance.js?v=7';
    var TOS_STYLE = 'assets/tos-modal.css?v=6';

    var overlay = null;
    var currentPlatform = 'other';
    var lastFocus = null;

    var BOOK_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
        'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/>' +
        '<path d="M4 4.5A2.5 2.5 0 0 1 6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15Z"/>' +
        '</svg>';

    var GAME_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
        'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
        '<path d="M6 8h12a4 4 0 0 1 3.9 4.9l-.8 3.4a2.5 2.5 0 0 1-4.3 1.2L15 16H9l-1.8 1.5a2.5 2.5 0 0 1-4.3-1.2l-.8-3.4A4 4 0 0 1 6 8Z"/>' +
        '<path d="M8 11v4M6 13h4M16 12h.01M18 14h.01"/>' +
        '</svg>';

    var IOS_STEPS = '<ol class="lv-dl-steps">' +
        '<li>Open LatticeVeil in <strong>Safari</strong>.</li>' +
        '<li>Tap the <strong>Share</strong> button &mdash; the square with an arrow.</li>' +
        '<li>Tap <strong>Add to Home Screen</strong>.</li>' +
        '<li>Tap <strong>Add</strong>, then open LatticeVeil from your Home Screen.</li>' +
        '</ol>';

    function detectPlatform() {
        var ua = navigator.userAgent || '';
        var ipadOs = navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
        if (/android/i.test(ua) && !/android\s*tv|googletv|smart-tv/i.test(ua)) return 'android';
        if (/iphone|ipad|ipod/i.test(ua) || ipadOs) return 'ios';
        return 'other';
    }

    function apkUrl() {
        return new URL(APK_URL, window.location.href).href;
    }

    function text(id, value) {
        var node = document.getElementById(id);
        if (node) node.textContent = value;
    }

    function build() {
        if (overlay) return overlay;

        overlay = document.createElement('div');
        overlay.className = 'lv-dl-overlay';
        overlay.id = 'lvDownloadSheet';
        overlay.hidden = true;
        overlay.innerHTML = [
            '<div class="lv-dl-card" role="dialog" aria-modal="true" aria-labelledby="lvDlTitle">',
            '  <div class="lv-dl-head">',
            '    <div>',
            '      <p class="lv-dl-kicker">LATTICEVEIL</p>',
            '      <h2 id="lvDlTitle">Download</h2>',
            '    </div>',
            '    <button type="button" class="lv-dl-close" aria-label="Close download options">&times;</button>',
            '  </div>',
            '  <p class="lv-dl-lead" id="lvDlLead"></p>',
            '  <div class="lv-dl-options">',
            '    <section class="lv-dl-option lv-dl-option--novel">',
            '      <span class="lv-dl-icon">' + BOOK_ICON + '</span>',
            '      <div class="lv-dl-body">',
            '        <div class="lv-dl-title-row">',
            '          <h3>LatticeVeil Reader</h3>',
            '          <span class="lv-dl-badge" id="lvDlNovelBadge">ANDROID</span>',
            '        </div>',
            '        <p class="lv-dl-copy" id="lvDlNovelCopy"></p>',
            '        <div class="lv-dl-extra" id="lvDlNovelExtra" hidden></div>',
            '      </div>',
            '      <button type="button" class="lv-dl-btn lv-dl-btn--primary" id="lvDlNovelBtn">DOWNLOAD NOVEL APP</button>',
            '    </section>',
            '    <section class="lv-dl-option lv-dl-option--game" aria-disabled="true">',
            '      <span class="lv-dl-icon">' + GAME_ICON + '</span>',
            '      <div class="lv-dl-body">',
            '        <div class="lv-dl-title-row">',
            '          <h3>LatticeVeil Game</h3>',
            '          <span class="lv-dl-badge lv-dl-badge--soon">COMING SOON</span>',
            '        </div>',
            '        <p class="lv-dl-copy">The voxel world and Veilnet, on Android.</p>',
            '      </div>',
            '      <button type="button" class="lv-dl-btn" disabled>COMING SOON</button>',
            '    </section>',
            '  </div>',
            '  <p class="lv-dl-note" id="lvDlNote"></p>',
            '</div>'
        ].join('');

        document.body.appendChild(overlay);

        overlay.addEventListener('click', function (event) {
            if (event.target === overlay) close();
        });
        overlay.querySelector('.lv-dl-close').addEventListener('click', close);
        overlay.querySelector('#lvDlNovelBtn').addEventListener('click', function () {
            var button = this;
            if (currentPlatform !== 'android') {
                close();
                return;
            }

            // Keep the sheet (and its feedback) visible until the terms are
            // actually on screen; never download around a failed gate.
            button.disabled = true;
            button.textContent = 'OPENING TERMS\u2026';
            openTermsThenDownload(function () {
                close();
            }, function () {
                button.disabled = false;
                button.textContent = 'DOWNLOAD NOVEL APP';
                text('lvDlNote', 'The download terms could not load. Check your connection and try again.');
            });
        });
        document.addEventListener('keydown', function (event) {
            if (event.key === 'Escape' && overlay && !overlay.hidden) close();
        });

        return overlay;
    }

    function open() {
        currentPlatform = detectPlatform();
        var isAndroid = currentPlatform === 'android';
        var isIos = currentPlatform === 'ios';
        var sheet = build();

        lastFocus = document.activeElement;

        text('lvDlLead', isAndroid
            ? 'Two apps, one world. Choose what you want on this device.'
            : isIos
                ? 'Install the reader from Safari, or check back for the game.'
                : 'The novel reader is an Android app.');
        text('lvDlNovelBadge', isAndroid ? 'ANDROID APP' : isIos ? 'HOME SCREEN' : 'ANDROID');
        text('lvDlNovelCopy', isAndroid
            ? 'The complete novel library in your pocket, offline. New chapters arrive in the background.'
            : isIos
                ? 'Keep LatticeVeil one tap away. Apple does not allow installing Android apps on iPhone or iPad.'
                : 'Open this page on an Android phone to install the reader.');

        var extra = document.getElementById('lvDlNovelExtra');
        if (extra) {
            extra.hidden = !isIos;
            extra.innerHTML = isIos ? IOS_STEPS : '';
        }

        var novelButton = document.getElementById('lvDlNovelBtn');
        if (novelButton) {
            novelButton.disabled = false;
            novelButton.textContent = isAndroid ? 'DOWNLOAD NOVEL APP' : isIos ? 'GOT IT' : 'CLOSE';
        }

        text('lvDlNote', isAndroid
            ? 'The reader is a small APK. The download terms appear first, without leaving this page.'
            : isIos
                ? 'Apple does not let a website create a Shortcut; the Home Screen app is the one-tap equivalent.'
                : '');

        sheet.hidden = false;
        document.body.classList.add('lv-dl-open');
        var closeButton = sheet.querySelector('.lv-dl-close');
        if (closeButton) closeButton.focus();
    }

    function close() {
        if (!overlay || overlay.hidden) return;
        overlay.hidden = true;
        document.body.classList.remove('lv-dl-open');
        if (!document.querySelector('.tos-modal') && lastFocus && typeof lastFocus.focus === 'function') {
            lastFocus.focus();
        }
    }

    function loadTerms(done, fail) {
        if (window.tosAcceptance) {
            done();
            return;
        }

        var existing = document.querySelector('script[data-lv-tos]');
        if (existing) {
            // A tag that already loaded but did not create the gate is dead;
            // remove it and fail now so the next tap can fetch a fresh copy.
            if (existing.getAttribute('data-lv-loaded') === '1') {
                existing.remove();
                fail();
                return;
            }
            var tries = 0;
            var timer = setInterval(function () {
                if (window.tosAcceptance) {
                    clearInterval(timer);
                    done();
                } else if (++tries > 20) {
                    clearInterval(timer);
                    existing.remove();
                    fail();
                }
            }, 100);
            return;
        }

        if (!document.querySelector('link[data-lv-tos]')) {
            var style = document.createElement('link');
            style.rel = 'stylesheet';
            style.href = TOS_STYLE;
            style.setAttribute('data-lv-tos', '1');
            document.head.appendChild(style);
        }

        // Reader pages load this script only for the download gate, so the
        // site-wide terms modal must not open on page load.
        window.LV_TOS_DOWNLOAD_ONLY = true;

        var script = document.createElement('script');
        script.src = TOS_SCRIPT;
        script.async = true;
        script.setAttribute('data-lv-tos', '1');
        script.onload = function () {
            script.setAttribute('data-lv-loaded', '1');
            if (window.tosAcceptance) {
                done();
            } else {
                script.remove();
                fail();
            }
        };
        script.onerror = function () {
            script.remove();
            fail();
        };
        document.head.appendChild(script);
    }

    function openTermsThenDownload(done, fail) {
        var url = apkUrl();

        function showTerms() {
            var terms = window.tosAcceptance;
            if (!terms) {
                fail();
                return;
            }
            terms.downloadAccepted = false;
            try { localStorage.removeItem('latticeveil_download_tos_accepted'); } catch (error) {}
            terms.pendingDownload = { url: url, filename: 'LatticeVeilReader.apk' };
            // Close the sheet first so its focus restoration cannot steal focus
            // back behind the terms that opens immediately afterwards.
            done();
            terms.showDownloadTOS('reader');
        }

        loadTerms(showTerms, fail);
    }

    window.LVDownloadApp = {
        open: open,
        close: close
    };
})();
