/* LatticeVeil - "install this site as an app" button + service worker hookup.
 * Chrome/Edge/Android use the real install prompt. Safari has no prompt, so the
 * button explains the Share > Add to Home Screen steps instead.
 */
(function () {
    'use strict';

    var DISMISS_KEY = 'lv_install_dismissed';
    var deferredPrompt = null;
    var button = null;
    var sheet = null;

    function isStandalone() {
        try {
            if (window.matchMedia('(display-mode: standalone)').matches) return true;
            if (window.matchMedia('(display-mode: minimal-ui)').matches) return true;
            return window.navigator.standalone === true;
        } catch (_) {
            return false;
        }
    }

    function isIos() {
        var ua = (window.navigator.userAgent || '').toLowerCase();
        if (/iphone|ipad|ipod/.test(ua)) return true;
        return ua.indexOf('macintosh') !== -1 && 'ontouchend' in document;
    }

    function isSafari() {
        var ua = window.navigator.userAgent || '';
        return /safari/i.test(ua) && !/chrome|chromium|edg|opr|android/i.test(ua);
    }

    function dismissed() {
        try { return localStorage.getItem(DISMISS_KEY) === '1'; } catch (_) { return false; }
    }

    function setDismissed() {
        try { localStorage.setItem(DISMISS_KEY, '1'); } catch (_) {}
    }

    function markStandalone() {
        if (!isStandalone()) return;
        document.documentElement.classList.add('lv-app-standalone');
        if (document.body) document.body.classList.add('app-standalone');
    }

    function buildButton() {
        if (button) return button;
        button = document.createElement('div');
        button.className = 'lv-install';
        button.id = 'lvInstallButton';
        button.innerHTML =
            '<button type="button" class="lv-install-main" aria-label="Install this reader as an app">' +
                '<span class="lv-install-mark" aria-hidden="true"></span>' +
                '<span class="lv-install-text">INSTALL APP</span>' +
            '</button>' +
            '<button type="button" class="lv-install-dismiss" aria-label="Hide install option">&times;</button>';
        document.body.appendChild(button);

        button.querySelector('.lv-install-main').addEventListener('click', promptInstall);
        button.querySelector('.lv-install-dismiss').addEventListener('click', function () {
            setDismissed();
            hideButton();
        });
        return button;
    }

    function showButton() {
        if (dismissed() || isStandalone()) return;
        buildButton();
        button.classList.add('is-visible');
    }

    function hideButton() {
        if (button) button.classList.remove('is-visible');
    }

    function buildSheet() {
        if (sheet) return sheet;
        sheet = document.createElement('div');
        sheet.className = 'lv-install-sheet';
        sheet.id = 'lvInstallSheet';
        sheet.setAttribute('role', 'dialog');
        sheet.setAttribute('aria-modal', 'true');
        sheet.innerHTML =
            '<div class="lv-install-card">' +
                '<button type="button" class="lv-install-close" aria-label="Close">&times;</button>' +
                '<h2>INSTALL THE READER</h2>' +
                '<ol class="lv-install-steps"></ol>' +
            '</div>';
        document.body.appendChild(sheet);

        sheet.querySelector('.lv-install-close').addEventListener('click', closeSheet);
        sheet.addEventListener('click', function (event) {
            if (event.target === sheet) closeSheet();
        });
        return sheet;
    }

    function fillSteps(steps) {
        var list = buildSheet().querySelector('.lv-install-steps');
        list.innerHTML = steps.map(function (step) { return '<li>' + step + '</li>'; }).join('');
    }

    function openSheet(steps) {
        fillSteps(steps);
        buildSheet().classList.add('is-open');
    }

    function closeSheet() {
        if (sheet) sheet.classList.remove('is-open');
    }

    function promptInstall() {
        if (deferredPrompt) {
            var prompt = deferredPrompt;
            deferredPrompt = null;
            try {
                prompt.prompt();
                prompt.userChoice.then(function (choice) {
                    if (choice && choice.outcome === 'accepted') hideButton();
                });
            } catch (_) {
                openSheet(fallbackSteps());
            }
            return;
        }

        if (isIos()) {
            openSheet([
                'Tap the <strong>Share</strong> button in Safari (the square with the arrow).',
                'Scroll down and choose <strong>Add to Home Screen</strong>.',
                'Confirm with <strong>Add</strong>. The reader opens full screen from your home screen.'
            ]);
            return;
        }

        openSheet(fallbackSteps());
    }

    function fallbackSteps() {
        if (isSafari()) {
            return [
                'Open the <strong>Share</strong> menu in Safari.',
                'Choose <strong>Add to Home Screen</strong>.'
            ];
        }
        return [
            'Open the browser menu (<strong>&#8942;</strong> or <strong>&#8943;</strong>).',
            'Choose <strong>Install app</strong> or <strong>Add to Home screen</strong>.',
            'Confirm to open the reader without a browser bar.'
        ];
    }

    function registerServiceWorker() {
        if (!('serviceWorker' in navigator)) return;
        if (location.protocol !== 'https:' && location.hostname !== 'localhost' && location.hostname !== '127.0.0.1') return;
        window.addEventListener('load', function () {
            navigator.serviceWorker.register('sw.js').catch(function () {});
        });
    }

    function init() {
        markStandalone();
        registerServiceWorker();

        if (isStandalone()) return;

        window.addEventListener('beforeinstallprompt', function (event) {
            event.preventDefault();
            deferredPrompt = event;
            showButton();
        });

        window.addEventListener('appinstalled', function () {
            deferredPrompt = null;
            setDismissed();
            hideButton();
        });

        document.addEventListener('keydown', function (event) {
            if (event.key === 'Escape') closeSheet();
        });

        if (isIos() || isSafari()) {
            showButton();
            return;
        }

        // Chromium only fires beforeinstallprompt once it considers the site
        // installable. Offer the button regardless, so the option is never
        // hidden; without a prompt it explains the browser menu route.
        setTimeout(function () {
            if (!deferredPrompt) showButton();
        }, 3000);
    }

    window.LVInstall = {
        prompt: promptInstall,
        show: showButton,
        hide: hideButton,
        reset: function () {
            try { localStorage.removeItem(DISMISS_KEY); } catch (_) {}
            showButton();
        },
        isInstalled: isStandalone
    };

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
