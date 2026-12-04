/* LatticeVeil reader app banner.
 *
 * Android is the only platform that can install the reader APK, so the banner
 * is shown only there and opens the site's normal download flow (terms gate
 * included); on reader pages it links back to the home page. iOS is never
 * offered an APK: tapping any download button there opens the site's notice
 * with Add to Home Screen instructions instead. Desktop sees the Windows
 * installer flow and no banner.
 */
(function () {
    'use strict';

    var DISMISS_KEY = 'lv_app_notice_dismissed';
    // Send the banner through the site's normal download flow (which includes
    // the terms gate), rather than linking the APK directly.
    var DOWNLOAD_PAGE = 'index.html';
    var notice = null;

    function isAndroid() {
        var ua = navigator.userAgent || '';
        return /android/i.test(ua) && !/android\s*tv|googletv|smart-tv/i.test(ua);
    }

    function dismissed() {
        try { return localStorage.getItem(DISMISS_KEY) === '1'; } catch (_) { return false; }
    }

    function build() {
        if (notice) return notice;

        notice = document.createElement('div');
        notice.className = 'lv-install lv-install-app';
        notice.id = 'lvAppNotice';
        notice.setAttribute('role', 'status');
        notice.innerHTML =
            '<a class="lv-install-main" href="' + DOWNLOAD_PAGE + '">' +
                '<span class="lv-install-mark" aria-hidden="true"></span>' +
                '<span class="lv-install-text">ANDROID APP &mdash; DOWNLOAD</span>' +
            '</a>' +
            '<button type="button" class="lv-install-dismiss" aria-label="Hide app notice">&times;</button>';

        document.body.appendChild(notice);

        notice.querySelector('.lv-install-main').addEventListener('click', function (event) {
            // On the home page this opens the platform-aware download dialog;
            // on the reader pages the link simply goes to that page.
            if (typeof window.handleDownload === 'function') {
                event.preventDefault();
                window.handleDownload(event);
            }
        });

        notice.querySelector('.lv-install-dismiss').addEventListener('click', function () {
            try { localStorage.setItem(DISMISS_KEY, '1'); } catch (_) {}
            hide();
        });

        return notice;
    }

    function show() {
        if (!isAndroid() || dismissed()) return;
        build().classList.add('is-visible');
    }

    function hide() {
        if (notice) notice.classList.remove('is-visible');
    }

    function registerServiceWorker() {
        if (!('serviceWorker' in navigator)) return;
        if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') return;
        window.addEventListener('load', function () {
            navigator.serviceWorker.register('sw.js').catch(function () {});
        });
    }

    function init() {
        registerServiceWorker();
        setTimeout(show, 1200);
    }

    // Kept so existing page code and bookmarks that call the old helper do not
    // throw; there is no install prompt any more.
    window.LVInstall = {
        isInstalled: function () { return false; },
        show: show,
        hide: hide,
        prompt: show,
        reset: function () {
            try { localStorage.removeItem(DISMISS_KEY); } catch (_) {}
            show();
        }
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
