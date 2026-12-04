/* LatticeVeil - app availability notice.
 *
 * The installable-web-app route is on hold: installing from Chrome did not
 * leave a working app on the phone, so the reader now says what is coming
 * instead of offering a prompt that goes nowhere. The Android app is being
 * built separately; this notice is the only install UI on the site.
 */
(function () {
    'use strict';

    var DISMISS_KEY = 'lv_app_notice_dismissed';
    var notice = null;

    function dismissed() {
        try { return localStorage.getItem(DISMISS_KEY) === '1'; } catch (_) { return false; }
    }

    function build() {
        if (notice) return notice;

        notice = document.createElement('div');
        notice.className = 'lv-install lv-install-soon';
        notice.id = 'lvAppNotice';
        notice.setAttribute('role', 'status');
        notice.innerHTML =
            '<span class="lv-install-main lv-install-soon-main">' +
                '<span class="lv-install-mark" aria-hidden="true"></span>' +
                '<span class="lv-install-text">ANDROID APP &mdash; COMING SOON</span>' +
            '</span>' +
            '<button type="button" class="lv-install-dismiss" aria-label="Hide app notice">&times;</button>';

        document.body.appendChild(notice);

        notice.querySelector('.lv-install-dismiss').addEventListener('click', function () {
            try { localStorage.setItem(DISMISS_KEY, '1'); } catch (_) {}
            hide();
        });

        return notice;
    }

    function show() {
        if (dismissed()) return;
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
