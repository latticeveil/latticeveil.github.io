/*
 * LatticeVeil Reader — a self-contained paged book engine.
 *
 * There is no chapter text in the APK. The reader downloads chapters from the
 * site's chapters/index.json, mirrors that catalogue exactly (new chapters
 * arrive, edited ones are replaced, removed ones disappear), and keeps every
 * chapter in IndexedDB so it reads with the network off. The index also lists
 * novels that have no chapters yet; they stay hidden until their first chapter
 * is published, so a planned novel needs no app update to appear.
 *
 * Pages are real CSS columns. A page turn is a sheet built from a clone of the
 * live text, rotated in 3D around the spine with a paper back and moving shade,
 * so the text itself turns instead of a screenshot.
 */
(function () {
    'use strict';

    var STORE = 'lvbook.v1';
    var MARGINS = { narrow: 14, regular: 22, wide: 32 };
    var TOP_BAR = 52;
    var BOTTOM_BAR = 46;
    var SYNC_INTERVAL_MS = 60 * 1000;
    var FLIP_MS = 560;

    var state = {
        book: '',
        chapter: 1,
        places: {},
        settings: {
            size: 19,
            leading: 1.62,
            theme: 'night',
            margins: 'regular',
            pages: 'auto',
            flow: 'horizontal',
            turn: 'page'
        },
        seen: {},
        onboarded: false,
        permissionSeen: false,
        permissionOptOut: false,
        coachSeen: false
    };

    var novels = [];
    var catalog = {};
    var library = null;
    var layout = { per: 1, pageW: 0, pageH: 0, gap: 0, pad: 22, step: 0, top: 0, cols: 1, spreads: 1 };
    var insets = { top: 0, right: 0, bottom: 0, left: 0 };
    var el = {};
    var openSheetId = null;
    var loaded = false;
    var chapterEpoch = 0;
    var chapterSwitchTimer = 0;
    var ready = false;
    var drag = null;
    var activeTurn = null;
    var saveTimer = 0;
    var toastTimer = 0;
    var LIBRARY_HOLD_MS = 1100;
    var libraryShownAt = 0;
    var libraryHoldUntil = 0;
    var libraryHoldTimer = 0;
    var fetchChipTimer = 0;
    var fetchChipHide = 0;
    var fetchChipShownAt = 0;
    var chromeTimer = 0;
    var syncing = null;
    var lastSyncAt = 0;
    var sheetKey = '';
    var sheetFront = null;
    var leafStageNode = null;
    var sweep = null;
    var sheetBack = null;
    var sheetStatic = null;
    var coachVisible = false;
    var coachPending = false;
    var lastRatio = 0;

    ['stage', 'pane', 'flow', 'chapterLabel', 'bookBtn',
        'pageInfo', 'railFill', 'prevBtn', 'nextBtn', 'menuBtn', 'displayBtn', 'backdrop',
        'contentsSheet', 'booksSheet', 'displaySheet', 'chapterList', 'bookList', 'syncBtn',
        'switchBookBtn', 'syncNote', 'tourBtn',
        'library', 'libraryKicker', 'libraryTitle', 'libraryBody', 'libraryBar', 'libraryTrack', 'libraryRetry',
        'toast', 'fetchChip', 'fetchChipText', 'pagesSeg', 'flowSeg', 'turnSeg', 'marginSeg',
        'sizeRange', 'leadRange', 'sizeValue', 'leadValue', 'themeRow', 'pagesHint', 'flowHint',
        'pagesField', 'turnField',
        'onboard', 'onboardArt', 'onboardKicker', 'onboardTitle', 'onboardBody',
        'onboardDemo', 'onboardDots', 'onboardNext', 'onboardSkip',
        'setup', 'setupInstallStatus', 'setupInstallBtn', 'setupNetworkStatus',
        'setupNetworkBtn', 'setupContinue', 'setupSkip', 'permissionsBtn',
        'coach', 'coachClose', 'coachDone', 'coachBookName', 'coachChapterName'
    ].forEach(function (id) {
        el[id] = document.getElementById(id);
    });

    /* ------------------------------------------------------------- helpers */

    function pad(n) {
        return (n < 10 ? '0' : '') + n;
    }

    function esc(text) {
        return String(text)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');
    }

    function clamp(n, low, high) {
        return n < low ? low : (n > high ? high : n);
    }

    function byOrder(a, b) {
        return (Number(a.order) || 99) - (Number(b.order) || 99);
    }

    function novel() {
        for (var i = 0; i < novels.length; i++) {
            if (novels[i].id === state.book) return novels[i];
        }
        return novels[0] || { id: '', title: 'LatticeVeil Reader', short: 'LATTICEVEIL', unit: 'CHAPTER', prefix: 'chapter-' };
    }

    function book() {
        return novel();
    }

    function list(which) {
        return catalog[which || state.book] || [];
    }

    function findChapter(n, which) {
        var rows = list(which);
        for (var i = 0; i < rows.length; i++) {
            if (rows[i].n === n) return rows[i];
        }
        return null;
    }

    // A saved place can point at a chapter that was since removed: land on the
    // closest one that still exists instead of refusing to open the novel.
    function nearestChapter(n, which) {
        var rows = list(which);
        if (!rows.length) return 0;
        if (findChapter(n, which)) return n;
        return rows.reduce(function (best, row) {
            return Math.abs(row.n - n) < Math.abs(best - n) ? row.n : best;
        }, rows[0].n);
    }

    function availableNovels() {
        return novels.filter(function (item) {
            return (catalog[item.id] || []).length > 0;
        });
    }

    function chapterTotal() {
        return availableNovels().reduce(function (sum, item) {
            return sum + (catalog[item.id] || []).length;
        }, 0);
    }

    function toast(message) {
        el.toast.textContent = message;
        el.toast.classList.add('show');
        window.clearTimeout(toastTimer);
        toastTimer = window.setTimeout(function () {
            el.toast.classList.remove('show');
        }, 2200);
    }

    // A slim, self-dismissing pill for background checks: it never blocks the
    // page, never appears during onboarding or over the library screen, and
    // only shows when the check lasts long enough to be worth mentioning.
    function chipAllowed() {
        return ready && loaded && !openSheetId && document.visibilityState === 'visible' &&
            el.library.hidden && !document.body.classList.contains('onboarding');
    }

    function showFetchChip(text) {
        if (!chipAllowed()) return;
        window.clearTimeout(fetchChipTimer);
        window.clearTimeout(fetchChipHide);
        if (el.fetchChip.hidden) fetchChipShownAt = Date.now();
        el.fetchChipText.textContent = text;
        el.fetchChip.hidden = false;
        window.requestAnimationFrame(function () {
            // A sync can finish before this frame runs; do not resurrect it.
            if (!el.fetchChip.hidden) el.fetchChip.classList.add('show');
        });
    }

    function hideFetchChip(immediate) {
        window.clearTimeout(fetchChipTimer);
        window.clearTimeout(fetchChipHide);
        if (immediate) {
            el.fetchChip.classList.remove('show');
            el.fetchChip.hidden = true;
            fetchChipShownAt = 0;
            return;
        }
        // Long enough to read, short enough to feel incidental: a download
        // that finishes in a blink still shows the pill for a moment.
        var held = fetchChipShownAt ? Date.now() - fetchChipShownAt : 0;
        var wait = fetchChipShownAt && held < 800 ? 800 - held : 0;
        fetchChipHide = window.setTimeout(function () {
            el.fetchChip.classList.remove('show');
            fetchChipHide = window.setTimeout(function () {
                el.fetchChip.hidden = true;
                fetchChipShownAt = 0;
            }, 260);
        }, wait);
    }

    function reducedMotion() {
        return Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    }

    /* --------------------------------------------------------- persistence */

    function snapshot() {
        return JSON.stringify({
            book: state.book,
            places: state.places,
            settings: state.settings,
            seen: state.seen,
            onboarded: state.onboarded,
            permissionSeen: state.permissionSeen,
            permissionOptOut: state.permissionOptOut,
            coachSeen: state.coachSeen
        });
    }

    function store() {
        var json = snapshot();
        try {
            window.localStorage.setItem(STORE, json);
        } catch (error) {
            /* storage full or unavailable: reading still works */
        }
        if (window.LVChrome && window.LVChrome.save) {
            try { window.LVChrome.save(json); } catch (error) { /* browser preview */ }
        }
    }

    function restore() {
        try {
            var raw = null;
            if (window.LVChrome && window.LVChrome.load) {
                try { raw = window.LVChrome.load(); } catch (error) { raw = null; }
            }
            if (!raw) raw = window.localStorage.getItem(STORE);
            if (!raw) return;
            var data = JSON.parse(raw);
            if (data.book) state.book = String(data.book);
            if (data.places) state.places = data.places;
            if (data.settings) {
                Object.keys(state.settings).forEach(function (key) {
                    if (data.settings[key] !== undefined) state.settings[key] = data.settings[key];
                });
            }
            if (data.seen && typeof data.seen === 'object') state.seen = data.seen;
            if (data.onboarded) state.onboarded = true;
            if (data.permissionSeen) state.permissionSeen = true;
            if (data.permissionOptOut) state.permissionOptOut = true;
            if (data.coachSeen) state.coachSeen = true;
            // "slide" was the old name for the animated turn.
            if (state.settings.turn === 'slide') state.settings.turn = 'page';
            if (state.settings.flow !== 'vertical' && state.settings.flow !== 'scroll') {
                state.settings.flow = 'horizontal';
            }
        } catch (error) {
            /* corrupt state: start clean */
        }
    }

    /* ------------------------------------------------ storage (IndexedDB) */

    var DB_NAME = 'latticeveil-reader';
    var DB_CHAPTERS = 'chapters';
    var DB_META = 'meta';
    var dbPromise = null;

    function libraryDb() {
        if (!window.indexedDB) return Promise.resolve(null);
        if (dbPromise) return dbPromise;
        dbPromise = new Promise(function (resolve) {
            var request = window.indexedDB.open(DB_NAME, 2);
            request.onupgradeneeded = function () {
                var db = request.result;
                if (!db.objectStoreNames.contains(DB_CHAPTERS)) {
                    db.createObjectStore(DB_CHAPTERS, { keyPath: 'id' });
                }
                if (!db.objectStoreNames.contains(DB_META)) {
                    db.createObjectStore(DB_META);
                }
            };
            request.onsuccess = function () { resolve(request.result); };
            request.onerror = function () { resolve(null); };
        });
        return dbPromise;
    }

    function libraryPut(record) {
        return libraryDb().then(function (db) {
            if (!db) return false;
            return new Promise(function (resolve) {
                var tx = db.transaction(DB_CHAPTERS, 'readwrite');
                tx.objectStore(DB_CHAPTERS).put(record);
                tx.oncomplete = function () { resolve(true); };
                tx.onerror = function () { resolve(false); };
            });
        });
    }

    function libraryGet(id) {
        return libraryDb().then(function (db) {
            if (!db) return null;
            return new Promise(function (resolve) {
                var tx = db.transaction(DB_CHAPTERS, 'readonly');
                var request = tx.objectStore(DB_CHAPTERS).get(id);
                request.onsuccess = function () { resolve(request.result || null); };
                request.onerror = function () { resolve(null); };
            });
        });
    }

    function libraryKeys() {
        return libraryDb().then(function (db) {
            if (!db) return [];
            return new Promise(function (resolve) {
                var tx = db.transaction(DB_CHAPTERS, 'readonly');
                var request = tx.objectStore(DB_CHAPTERS).getAllKeys();
                request.onsuccess = function () { resolve(request.result || []); };
                request.onerror = function () { resolve([]); };
            });
        });
    }

    function libraryDelete(ids) {
        if (!ids.length) return Promise.resolve();
        return libraryDb().then(function (db) {
            if (!db) return;
            return new Promise(function (resolve) {
                var tx = db.transaction(DB_CHAPTERS, 'readwrite');
                var store = tx.objectStore(DB_CHAPTERS);
                ids.forEach(function (id) { store.delete(id); });
                tx.oncomplete = resolve;
                tx.onerror = resolve;
            });
        });
    }

    function metaGet(key) {
        return libraryDb().then(function (db) {
            if (!db) return null;
            return new Promise(function (resolve) {
                var tx = db.transaction(DB_META, 'readonly');
                var request = tx.objectStore(DB_META).get(key);
                request.onsuccess = function () { resolve(request.result || null); };
                request.onerror = function () { resolve(null); };
            });
        });
    }

    function metaPut(key, value) {
        return libraryDb().then(function (db) {
            if (!db) return false;
            return new Promise(function (resolve) {
                var tx = db.transaction(DB_META, 'readwrite');
                tx.objectStore(DB_META).put(value, key);
                tx.oncomplete = function () { resolve(true); };
                tx.onerror = function () { resolve(false); };
            });
        });
    }

    /* ------------------------------------------------------------- network */

    function getText(url) {
        return window.fetch(url, { cache: 'no-store' }).then(function (response) {
            if (!response.ok) throw new Error('HTTP ' + response.status);
            return response.text();
        });
    }

    function chapterFile(which, n) {
        var meta = null;
        for (var i = 0; i < novels.length; i++) if (novels[i].id === which) meta = novels[i];
        return ((meta && meta.prefix) || 'chapter-') + pad(n) + '.md';
    }

    function chapterText(which, n) {
        var key = which + ':' + n;
        return libraryGet(key).then(function (record) {
            if (record && record.text) return record.text;
            // Not downloaded (first run, or the download failed): read it live
            // and keep it, so it is available offline from then on.
            var entry = findChapter(n, which);
            var file = (entry && entry.file) || chapterFile(which, n);
            return getText('/net/chapters/' + which + '/' + encodeURIComponent(file)).then(function (raw) {
                return applyDownload({
                    book: which,
                    n: n,
                    file: file,
                    title: (entry && entry.title) || '',
                    bytes: (entry && entry.bytes) || 0,
                    sha1: (entry && entry.sha1) || ''
                }, raw).then(function (record) {
                    return record ? raw : Promise.reject(new Error('could not store chapter'));
                });
            });
        });
    }

    /* -------------------------------------------------------------- titles */

    function titleOf(text) {
        var lines = String(text).split('\n');
        for (var i = 0; i < lines.length && i < 8; i++) {
            var line = lines[i].trim();
            if (!line) continue;
            var heading = /^#{1,4}\s*(.*)$/.exec(line);
            if (!heading) break;
            var words = heading[1].replace(/[*_`]/g, '').trim();
            if (!words || /^(FRAME|KNOT|CHAPTER)\s*\d+$/i.test(words)) continue;
            return words.replace(/^(FRAME|KNOT|CHAPTER)\s*\d+\s*[:.\u2014-]\s*/i, '').toUpperCase();
        }
        return '';
    }

    /* -------------------------------------------------------------- markdown */

    function inline(text) {
        var out = esc(text);
        out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
        out = out.replace(/(^|[\s(])\*([^*\s][^*]*?)\*(?=[\s.,;:!?)\u2014-]|$)/g, '$1<em>$2</em>');
        out = out.replace(/(^|[\s(])_([^_\s][^_]*?)_(?=[\s.,;:!?)\u2014-]|$)/g, '$1<em>$2</em>');
        return out;
    }

    function codaBody(n) {
        var meta = book();
        var next = findChapter(n + 1);
        var html = '<span class="coda-label">' + esc(meta.unit) + ' ' + pad(n) + ' ENDS</span>';
        if (next) {
            html += '<button class="coda-next" data-goto="' + next.n + '">' +
                esc(meta.unit) + ' ' + pad(next.n) + ' \u00b7 ' + esc(next.title) + '</button>';
        } else {
            html += '<span class="coda-label">END OF NOVEL</span>';
        }
        return html;
    }

    function coda(n) {
        return '<div class="coda">' + codaBody(n) + '</div>';
    }

    // A chapter downloaded mid-read gives the open page its "next" link late.
    function refreshCoda() {
        var node = el.flow.querySelector('.coda');
        if (!node) return;
        // Always rewritten: a removed next chapter must not stay on the page.
        node.innerHTML = codaBody(state.chapter);
    }

    function renderMarkdown(raw, n) {
        var lines = String(raw).replace(/\r\n?/g, '\n').split('\n');
        var body = [];
        var paragraph = [];
        var bullets = null;
        var quote = [];
        var start = 0;
        var titled = false;

        while (start < lines.length) {
            var head = lines[start].trim();
            if (!head) { start++; continue; }
            if (/^#{1,4}\s/.test(head)) { titled = true; start++; continue; }
            if (!titled && /^(\*{3,}|-{3,}|_{3,})$/.test(head)) { start++; continue; }
            break;
        }

        function flushParagraph() {
            if (!paragraph.length) return;
            body.push('<p>' + inline(paragraph.join(' ')) + '</p>');
            paragraph = [];
        }

        function flushBullets() {
            if (!bullets) return;
            body.push('<ul>' + bullets.join('') + '</ul>');
            bullets = null;
        }

        function flushQuote() {
            if (!quote.length) return;
            body.push('<blockquote>' + inline(quote.join(' ')) + '</blockquote>');
            quote = [];
        }

        for (var i = start; i < lines.length; i++) {
            var line = lines[i].trim();

            if (!line) {
                flushParagraph();
                flushBullets();
                flushQuote();
                continue;
            }

            if (/^(\*{3,}|-{3,}|_{3,})$/.test(line)) {
                flushParagraph();
                flushBullets();
                flushQuote();
                body.push('<div class="divider">\u00b7 \u00b7 \u00b7</div>');
                continue;
            }

            var heading = /^(#{1,4})\s*(.*)$/.exec(line);
            if (heading) {
                flushParagraph();
                flushBullets();
                flushQuote();
                var text = heading[2].replace(/[*_`]/g, '').trim();
                if (text) body.push('<h3>' + esc(text) + '</h3>');
                continue;
            }

            if (/^>\s?/.test(line)) {
                flushParagraph();
                flushBullets();
                quote.push(line.replace(/^>\s?/, ''));
                continue;
            }

            if (/^[-*\u2022]\s+/.test(line)) {
                flushParagraph();
                flushQuote();
                bullets = bullets || [];
                bullets.push('<li>' + inline(line.replace(/^[-*\u2022]\s+/, '')) + '</li>');
                continue;
            }

            flushBullets();
            flushQuote();
            paragraph.push(line);
        }

        flushParagraph();
        flushBullets();
        flushQuote();

        return body.join('') + coda(n);
    }

    function renderChapter(raw, n) {
        var meta = book();
        var entry = findChapter(n);
        var title = (entry && entry.title) || titleOf(raw) || (meta.unit + ' ' + pad(n));
        el.flow.innerHTML =
            '<p class="kicker">' + esc(meta.unit) + ' ' + pad(n) + '</p>' +
            '<h2 class="chapter-title">' + esc(title) + '</h2>' +
            renderMarkdown(raw, n);
        dropSheetClones();
    }

    /* ---------------------------------------------------------- page layout */

    function flowMode() {
        return state.settings.flow || 'horizontal';
    }

    function applyFlow() {
        var flow = flowMode();
        document.body.setAttribute('data-flow', flow);
        if (el.pane) {
            el.pane.style.transform = '';
            el.pane.classList.remove('v-out-up', 'v-out-down', 'v-in-up', 'v-in-down');
        }
        if (el.turnField) el.turnField.hidden = flow !== 'horizontal';
        if (el.pagesField) el.pagesField.hidden = flow === 'scroll';
        if (flow === 'scroll') showChrome(true);
        if (el.prevBtn) {
            el.prevBtn.setAttribute('aria-label', flow === 'scroll' ? 'Previous chapter' : 'Previous page');
            el.nextBtn.setAttribute('aria-label', flow === 'scroll' ? 'Next chapter' : 'Next page');
        }
        if (el.flowHint) {
            el.flowHint.textContent = flow === 'vertical'
                ? 'Swipe up for the next page, down for the previous one.'
                : (flow === 'scroll'
                    ? 'Continuous vertical scroll. Use the chapter arrows or the top bar to change chapters.'
                    : 'Swipe left or right for the next page.');
        }
    }

    function scrollRatio() {
        if (!el.pane) return 0;
        var max = el.pane.scrollHeight - el.pane.clientHeight;
        return max > 0 ? clamp(el.pane.scrollTop / max, 0, 1) : 0;
    }

    function setScrollRatio(ratio) {
        if (!el.pane) return;
        var max = Math.max(0, el.pane.scrollHeight - el.pane.clientHeight);
        el.pane.scrollTop = clamp(ratio || 0, 0, 1) * max;
        lastRatio = scrollRatio();
        updateChrome();
    }

    function measure() {
        var settings = state.settings;
        var vw = window.innerWidth;
        var vh = window.innerHeight;
        var wide = vw >= 620;
        var pad = Math.round((MARGINS[settings.margins] || MARGINS.regular) * (wide ? 1.7 : 1));

        if (settings.flow === 'scroll') {
            var scrollStyle = el.flow.style;
            scrollStyle.position = 'relative';
            scrollStyle.left = '0px';
            scrollStyle.top = '0px';
            scrollStyle.width = 'auto';
            scrollStyle.height = 'auto';
            scrollStyle.columnWidth = 'auto';
            scrollStyle.columnGap = 'normal';
            scrollStyle.transform = 'none';
            scrollStyle.fontSize = Number(settings.size).toFixed(2) + 'px';
            scrollStyle.lineHeight = String(settings.leading);
            scrollStyle.padding = (TOP_BAR + insets.top + 14) + 'px ' + pad + 'px '
                + (BOTTOM_BAR + insets.bottom + 28) + 'px';
            layout = {
                per: 1, pageW: vw, pageH: vh, gap: 0, pad: pad, step: 0,
                top: TOP_BAR + insets.top, vw: vw, vh: vh, cols: 1, spreads: 1,
            };
            document.body.setAttribute('data-pages', 'one');
            el.pagesHint.textContent = 'One continuous column; there are no pages to turn.';
            return;
        }

        var top = TOP_BAR + insets.top + 8;
        var bottom = BOTTOM_BAR + insets.bottom + 8;
        el.pane.scrollTop = 0;

        var per = settings.pages === 'two' ? 2 : (settings.pages === 'one' ? 1 : (wide ? 2 : 1));
        var gap = Math.round(pad * (per === 2 ? 2.4 : 2));
        var pageW = Math.floor((vw - pad * 2 - (per - 1) * gap) / per);
        var pageH = Math.max(180, vh - top - bottom);
        var fontSize = settings.size * (per === 2 ? (wide ? 1.16 : 1.08) : 1);

        var style = el.flow.style;
        style.position = 'absolute';
        style.left = pad + 'px';
        style.top = top + 'px';
        style.width = (per * pageW + (per - 1) * gap) + 'px';
        style.height = pageH + 'px';
        style.padding = '0';
        style.columnWidth = pageW + 'px';
        style.columnGap = gap + 'px';
        style.fontSize = fontSize.toFixed(2) + 'px';
        style.lineHeight = String(settings.leading);

        layout = {
            per: per,
            pageW: pageW,
            pageH: pageH,
            gap: gap,
            pad: pad,
            step: pageW + gap,
            top: top,
            vw: vw,
            vh: vh,
            cols: 1,
            spreads: 1
        };

        document.body.setAttribute('data-pages', per === 2 ? 'two' : 'one');

        var width = el.flow.scrollWidth;
        layout.cols = Math.max(1, Math.round((width + gap) / (pageW + gap)));
        layout.spreads = Math.max(1, Math.ceil(layout.cols / per));
        el.pagesHint.textContent = per === 2
            ? 'Two pages side by side, book style.'
            : 'One page at a time, with a page turn.';
    }

    function offsetOf(spread) {
        return -(spread * layout.per * layout.step);
    }

    function paint(x, animate) {
        var flow = el.flow;
        var slide = Boolean(animate && state.settings.turn === 'slide');
        if (slide) {
            flow.style.transition = 'transform 300ms cubic-bezier(.22, .61, .36, 1)';
            flow.style.transform = 'translate3d(' + x + 'px, 0, 0)';
            return;
        }
        // A snap must really snap: a running slide would otherwise carry the
        // new page in from the old spot and leave the sheet misaligned.
        if (flow.getAnimations) {
            var running = flow.getAnimations();
            for (var i = 0; i < running.length; i++) running[i].cancel();
        }
        flow.style.transition = 'none';
        flow.style.transform = 'translate3d(' + x + 'px, 0, 0)';
    }

    function ratioNow() {
        if (flowMode() === 'scroll') return scrollRatio();
        return layout.spreads > 1 ? state.spread / (layout.spreads - 1) : 0;
    }

    function updateChrome() {
        if (flowMode() === 'scroll') {
            var scroll = scrollRatio();
            lastRatio = scroll;
            el.pageInfo.textContent = 'CH ' + state.chapter + ' \u00b7 ' + Math.round(scroll * 100) + '%';
            el.railFill.style.width = (scroll * 100) + '%';
            el.prevBtn.disabled = false;
            el.nextBtn.disabled = false;
            return;
        }
        el.pageInfo.textContent = (state.spread + 1) + ' / ' + layout.spreads;
        var pct = layout.spreads > 1 ? (state.spread / (layout.spreads - 1)) * 100 : 100;
        el.railFill.style.width = pct + '%';
        el.prevBtn.disabled = false;
        el.nextBtn.disabled = false;
        lastRatio = ratioNow();
    }

    function rememberPlace() {
        if (!loaded) return;
        var place = state.places[state.book] || {};
        place.chapter = state.chapter;
        place.ratio = ratioNow();
        lastRatio = place.ratio;
        state.places[state.book] = place;
        window.clearTimeout(saveTimer);
        saveTimer = window.setTimeout(store, 350);
    }

    function goToSpread(spread, animate) {
        if (flowMode() === 'scroll') return;
        if (layout.vw !== window.innerWidth || layout.vh !== window.innerHeight) {
            measure();
        }
        spread = clamp(spread, 0, layout.spreads - 1);
        var changed = spread !== state.spread;
        state.spread = spread;
        var x = offsetOf(spread);
        var turn = state.settings.turn;

        if (animate && changed && turn === 'fade') {
            var pane = el.pane;
            pane.classList.add('fade-out');
            window.setTimeout(function () {
                paint(x, false);
                pane.classList.remove('fade-out');
                pane.classList.add('fade-in');
                window.setTimeout(function () { pane.classList.remove('fade-in'); }, 210);
            }, 150);
        } else {
            paint(x, Boolean(animate && changed));
        }

        updateChrome();
        rememberPlace();
    }

    function relayout() {
        applyFlow();
        var ratio = lastRatio;
        abortTurns();
        measure();
        if (!loaded) return;
        if (flowMode() === 'scroll') {
            setScrollRatio(ratio);
            rememberPlace();
        }
        else goToSpread(Math.round(ratio * (layout.spreads - 1)), false);
    }

    /* ----------------------------------------------------------- page turn */

    function dropSheetClones() {
        sheetFront = null;
        sheetBack = null;
        sheetStatic = null;
        sheetKey = '';
    }

    // Leaves live in their own perspective box: the text flow keeps its flat
    // plane, so pagination stays exact while pages swing in real 3D above it.
    function leafStage() {
        if (!leafStageNode) {
            leafStageNode = document.createElement('div');
            leafStageNode.className = 'leaf-stage';
            el.pane.appendChild(leafStageNode);
        }
        return leafStageNode;
    }

    function cloneFlow() {
        var clone = el.flow.cloneNode(true);
        clone.removeAttribute('id');
        clone.classList.add('flow-ghost');
        clone.style.transition = 'none';
        clone.style.transform = 'none';
        return clone;
    }

    function ensureClones() {
        var key = [state.book, state.chapter, layout.pageW, layout.pageH,
            state.settings.size, state.settings.leading, state.settings.margins].join('|');
        if (key === sheetKey && sheetFront) return;
        sheetKey = key;
        sheetFront = cloneFlow();
        sheetBack = cloneFlow();
        sheetStatic = layout.per === 2 ? cloneFlow() : null;
    }

    function placeClone(clone, page) {
        clone.style.left = (-(page * layout.step)) + 'px';
        clone.style.top = '0px';
    }

    function shade() {
        var node = document.createElement('div');
        node.className = 'leaf-shade';
        return node;
    }

    function sheetFace(kind, clone, page) {
        var face = document.createElement('div');
        face.className = 'leaf-face leaf-' + kind;
        placeClone(clone, page);
        face.appendChild(clone);
        face.appendChild(shade());
        return face;
    }

    function sheetBox(node, left) {
        node.style.left = left + 'px';
        node.style.top = layout.top + 'px';
        node.style.width = layout.pageW + 'px';
        node.style.height = layout.pageH + 'px';
        return node;
    }

    function setAngle(turn, angle) {
        turn.angle = angle;
        turn.sheet.style.transform = 'rotateY(' + angle + 'deg)';
    }

    function prepareTurn(direction) {
        var target = clamp(state.spread + direction, 0, layout.spreads - 1);
        if (target === state.spread) return null;
        ensureClones();

        var per = layout.per;
        var currentRight = state.spread * per + per - 1;
        var targetLeft = target * per;
        // Forward lifts the current right page and shows the target left page
        // on its back. Backward brings the target left page in from the spine,
        // so both faces show that same incoming page (no flash at the end).
        var frontPage = direction > 0 ? currentRight : targetLeft;
        var backPage = targetLeft;

        // The target is painted first: as the sheet lifts, the page that will be
        // read is already underneath it.
        paint(offsetOf(target), false);

        // The sheet sits in a screen slot, not at the flow's absolute x: the
        // flow is already shifted to the target spread. Forward turns lift the
        // right page, backward turns land on the left page.
        var slot = layout.pad + (direction > 0 ? (per - 1) * layout.step : 0);
        var sheet = sheetBox(document.createElement('div'), slot);
        sheet.className = 'leaf turning';
        sheet.appendChild(sheetFace('front', sheetFront, frontPage));
        sheet.appendChild(sheetFace('back', sheetBack, backPage));
        leafStage().appendChild(sheet);

        var cover = null;
        if (per === 2 && direction > 0 && sheetStatic) {
            cover = sheetBox(document.createElement('div'), layout.pad);
            cover.className = 'leaf leaf-flat';
            var face = document.createElement('div');
            face.className = 'leaf-face';
            placeClone(sheetStatic, state.spread * per);
            face.appendChild(sheetStatic);
            face.appendChild(shade());
            cover.appendChild(face);
            leafStage().appendChild(cover);
        }

        var turn = {
            sheet: sheet,
            cover: cover,
            target: target,
            direction: direction,
            start: direction > 0 ? 0 : -180,
            end: direction > 0 ? -180 : 0,
            alive: true,
            abortCommit: true,
            animation: null,
            deadline: 0
        };
        setAngle(turn, turn.start);
        return turn;
    }

    function destroyTurn(turn) {
        if (!turn) return;
        turn.alive = false;
        if (turn.animation) {
            try {
                turn.animation.onfinish = null;
                turn.animation.cancel();
            } catch (error) { /* old WebView without WAAPI */ }
            turn.animation = null;
        }
        if (turn.sheet && turn.sheet.parentNode) turn.sheet.parentNode.removeChild(turn.sheet);
        if (turn.cover && turn.cover.parentNode) turn.cover.parentNode.removeChild(turn.cover);
    }

    function commitTurn(turn) {
        if (!turn || turn.alive === false) return;
        state.spread = turn.target;
        destroyTurn(turn);
        updateChrome();
        rememberPlace();
    }

    function cancelTurn(turn) {
        if (!turn) return;
        destroyTurn(turn);
        paint(offsetOf(state.spread), false);
    }

    function animateTurn(turn, to, done) {
        if (!turn || turn.alive === false) return;
        var from = typeof turn.angle === 'number' ? turn.angle : turn.start;
        var travel = Math.abs(to - from);
        var duration = Math.max(140, Math.round(FLIP_MS * travel / 180));
        var finished = false;

        function finish() {
            if (finished || turn.alive === false) return;
            finished = true;
            turn.animation = null;
            turn.deadline = 0;
            setAngle(turn, to);
            done();
        }

        if (!travel) { finish(); return; }
        var anim = null;
        try {
            anim = turn.sheet.animate([
            { transform: 'rotateY(' + from + 'deg)' },
            { transform: 'rotateY(' + to + 'deg)' }
        ], {
            duration: duration,
            easing: 'cubic-bezier(.32, .04, .22, 1)',
            fill: 'forwards'
        });
        } catch (error) {
            // If the compositor cannot animate, land the page immediately
            // instead of leaving a half-turned sheet on screen.
            finish();
            return;
        }
        turn.animation = anim;
        turn.deadline = Date.now() + duration + 600;
        anim.onfinish = finish;
        // Animation events are paused while the app is in the background; the
        // timer and the watchdog make sure the turn still lands instead of
        // leaving a sheet up.
        window.setTimeout(finish, duration + 180);
    }

    // A turn is tracked as active until it lands. If the user starts another
    // gesture while it is still animating, the old turn is settled first so
    // two leaves can never stack on top of one another.
    function settleTurn(turn, to, commit) {
        if (!turn || turn.alive === false) return;
        turn.abortCommit = Boolean(commit);
        activeTurn = turn;
        animateTurn(turn, to, function () {
            if (activeTurn !== turn) return;
            activeTurn = null;
            if (commit) commitTurn(turn);
            else cancelTurn(turn);
        });
    }

    function abortTurns() {
        if (sweep) settleSweep(sweep);
        if (drag) cancelDrag();
        if (activeTurn) {
            var turn = activeTurn;
            activeTurn = null;
            if (turn.abortCommit === false) cancelTurn(turn);
            else commitTurn(turn);
        }
    }

    function flipPage(direction) {
        var turn = prepareTurn(direction);
        if (!turn) return false;
        settleTurn(turn, turn.end, true);
        return true;
    }

    // Chapter to chapter: the current page sweeps away while the next chapter
    // renders underneath it.
    function sweepChapter(direction, next) {
        if (sweep) return;
        ensureClones();
        var per = layout.per;
        var page = state.spread * per + per - 1;

        var sheet = sheetBox(document.createElement('div'), layout.pad + (per - 1) * layout.step);
        sheet.className = 'leaf turning';
        sheet.appendChild(sheetFace('front', sheetFront, page));
        var back = document.createElement('div');
        back.className = 'leaf-face leaf-back leaf-paper';
        back.appendChild(shade());
        sheet.appendChild(back);
        setAngle({ sheet: sheet }, 0);
        leafStage().appendChild(sheet);

        var cover = null;
        if (per === 2 && sheetStatic) {
            cover = sheetBox(document.createElement('div'), layout.pad);
            cover.className = 'leaf leaf-flat';
            var face = document.createElement('div');
            face.className = 'leaf-face';
            placeClone(sheetStatic, state.spread * per);
            face.appendChild(sheetStatic);
            face.appendChild(shade());
            cover.appendChild(face);
            leafStage().appendChild(cover);
        }

        var turn = {
            sheet: sheet,
            cover: cover,
            settled: false,
            next: next,
            direction: direction,
            animation: null,
            deadline: Date.now() + FLIP_MS + 600
        };
        sweep = turn;

        var anim = null;
        try {
            anim = sheet.animate([
                { transform: 'rotateY(0deg)' },
                { transform: 'rotateY(-180deg)' }
            ], { duration: FLIP_MS, easing: 'cubic-bezier(.32, .04, .22, 1)', fill: 'forwards' });
        } catch (error) {
            // No compositor animation: swap the chapter immediately rather
            // than leaving the sweep sheet covering the reader.
            settleSweep(turn);
            openChapter(state.book, next, direction > 0 ? 'start' : 'end');
            return;
        }
        turn.animation = anim;
        anim.onfinish = function () { settleSweep(turn); };
        // The chapter swap still happens if animation events are throttled.
        window.setTimeout(function () { settleSweep(turn); }, FLIP_MS + 180);

        window.setTimeout(function () {
            if (sweep !== turn) return;
            openChapter(state.book, next, direction > 0 ? 'start' : 'end');
        }, Math.round(FLIP_MS * 0.42));
    }

    function settleSweep(turn) {
        if (turn.settled) return;
        turn.settled = true;
        if (turn.animation) {
            try {
                turn.animation.onfinish = null;
                turn.animation.cancel();
            } catch (error) { /* old WebView without WAAPI */ }
            turn.animation = null;
        }
        if (turn.sheet && turn.sheet.parentNode) turn.sheet.parentNode.removeChild(turn.sheet);
        if (turn.cover && turn.cover.parentNode) turn.cover.parentNode.removeChild(turn.cover);
        if (sweep === turn) sweep = null;
    }

    function verticalPaneSwap(direction, swap) {
        var pane = el.pane;
        var name = direction > 0 ? 'up' : 'down';
        pane.classList.remove('v-out-up', 'v-out-down', 'v-in-up', 'v-in-down');
        if (reducedMotion()) {
            swap();
            return;
        }
        // Force the class removal to take effect before adding the next half.
        void pane.offsetWidth;
        pane.classList.add('v-out-' + name);
        window.setTimeout(function () {
            var result = swap();
            var settle = function () {
                pane.classList.remove('v-out-' + name);
                pane.classList.add('v-in-' + name);
                window.setTimeout(function () {
                    pane.classList.remove('v-in-' + name);
                }, 240);
            };
            if (result && typeof result.then === 'function') result.then(settle, settle);
            else settle();
        }, 155);
    }

    function verticalAdvance(direction) {
        var target = state.spread + direction;
        if (target >= 0 && target < layout.spreads) {
            verticalPaneSwap(direction, function () { goToSpread(target, false); });
            return;
        }
        var next = state.chapter + direction;
        if (!findChapter(next)) {
            toast(direction > 0 ? 'Last chapter' : 'First chapter');
            return;
        }
        verticalPaneSwap(direction, function () {
            return openChapter(state.book, next, direction > 0 ? 'start' : 'end');
        });
    }

    function advance(direction) {
        abortTurns();
        if (flowMode() === 'scroll') { turnChapter(direction); return; }
        if (flowMode() === 'vertical') { verticalAdvance(direction); return; }
        if (state.settings.turn === 'page' && !reducedMotion()) {
            var target = state.spread + direction;
            if (target >= 0 && target < layout.spreads) {
                flipPage(direction);
                return;
            }
            var next = state.chapter + direction;
            if (!findChapter(next)) {
                paint(offsetOf(state.spread), true);
                toast(direction > 0 ? 'Last chapter' : 'First chapter');
                return;
            }
            sweepChapter(direction, next);
            return;
        }

        var turn = state.settings.turn;
        if (direction > 0) {
            if (state.spread < layout.spreads - 1) goToSpread(state.spread + 1, turn !== 'none');
            else turnChapter(1);
        } else {
            if (state.spread > 0) goToSpread(state.spread - 1, turn !== 'none');
            else turnChapter(-1);
        }
    }

    /* ----------------------------------------------------------- chapters */

    function showLibrary(options) {
        options = options || {};
        window.clearTimeout(libraryHoldTimer);
        libraryHoldTimer = 0;
        libraryHoldUntil = 0;
        libraryShownAt = Date.now();
        el.library.hidden = false;
        el.libraryKicker.textContent = 'LATTICEVEIL READER';
        el.libraryTitle.textContent = options.title || 'Fetching the library';
        el.libraryBody.textContent = options.body || 'One moment.';
        el.libraryTrack.hidden = !options.progress;
        el.libraryRetry.hidden = !options.retry;
        el.libraryBar.style.width = (options.progress ? options.progress * 100 : 0) + '%';
    }

    // Keep a visible library screen up for at least `ms` from when it appeared.
    function holdLibrary(ms) {
        if (el.library.hidden || !libraryShownAt) return;
        var shownFor = Date.now() - libraryShownAt;
        if (shownFor < ms) {
            libraryHoldUntil = Math.max(libraryHoldUntil, Date.now() + (ms - shownFor));
        }
    }

    // The first-run download screen stays up for a moment even when the
    // chapters arrive almost instantly, so the download is seen happening.
    function hideLibrary() {
        var left = libraryHoldUntil - Date.now();
        if (left > 0) {
            if (!libraryHoldTimer) {
                libraryHoldTimer = window.setTimeout(function () {
                    libraryHoldTimer = 0;
                    hideLibrary();
                }, left);
            }
            return;
        }
        libraryHoldUntil = 0;
        el.library.hidden = true;
        maybeShowCoach();
    }

    function cancelChapterSwitch() {
        if (chapterSwitchTimer) {
            window.clearTimeout(chapterSwitchTimer);
            chapterSwitchTimer = 0;
        }
    }

    function openChapter(which, n, where) {
        var rows = list(which);
        if (!rows.length) {
            if (!list(state.book).length) {
                showLibrary({
                    title: 'Downloading the library',
                    body: 'Chapters are downloaded once, then kept on this device.',
                    progress: true
                });
            }
            return Promise.resolve(false);
        }
        if (!findChapter(n, which)) {
            toast('Chapter ' + n + ' is not available.');
            return Promise.resolve(false);
        }
        var target = n;

        cancelChapterSwitch();
        abortTurns();
        var epoch = ++chapterEpoch;
        return chapterText(which, target).then(function (raw) {
            if (epoch !== chapterEpoch) return false;
            // A gesture can start while this chapter is downloading; never
            // leave its leaf over the newly rendered chapter.
            abortTurns();
            state.book = which;
            state.chapter = target;
            document.body.setAttribute('data-book', which);

            renderChapter(raw, target);
            measure();

            var place = state.places[which] || {};
            var ratio = 0;
            if (where === 'end') ratio = 1;
            else if (where === 'resume' && place.chapter === target) ratio = place.ratio || 0;
            var spread = Math.round(ratio * (layout.spreads - 1));

            window.LVBook.last = { where: where, spreads: layout.spreads, target: spread, ratio: ratio };
            if (flowMode() === 'scroll') {
                state.spread = 0;
                loaded = true;
                setScrollRatio(ratio);
            } else {
                goToSpread(spread, false);
                loaded = true;
            }
            state.seen[which + ':' + target] = 1;
            rememberPlace();
            el.bookBtn.textContent = book().short;
            el.chapterLabel.textContent = book().unit + ' ' + pad(target);
            el.prevBtn.setAttribute('aria-label', flowMode() === 'scroll' ? 'Previous chapter' : 'Previous page');
            el.nextBtn.setAttribute('aria-label', flowMode() === 'scroll' ? 'Next chapter' : 'Next page');
            hideLibrary();
            maybeShowCoach();
            updateChrome();
            renderBookList();
            store();
            return true;
        }).catch(function (error) {
            if (epoch !== chapterEpoch) return false;
            toast('Chapter unavailable: ' + (error && error.message ? error.message : 'not downloaded'));
            if (!loaded) {
                showLibrary({
                    title: 'Chapter not on this device',
                    body: 'It will download on the next check. Tap below to try again now.',
                    retry: true,
                    progress: false
                });
            }
            return false;
        });
    }

    function turnChapter(direction) {
        var next = state.chapter + direction;
        if (!findChapter(next)) {
            if (flowMode() !== 'scroll') paint(offsetOf(state.spread), true);
            toast(direction > 0 ? 'Last chapter' : 'First chapter');
            return;
        }

        if (flowMode() === 'scroll') {
            openChapter(state.book, next, direction > 0 ? 'start' : 'end');
            return;
        }
        if (flowMode() === 'vertical') {
            verticalPaneSwap(direction, function () {
                return openChapter(state.book, next, direction > 0 ? 'start' : 'end');
            });
            return;
        }

        var mode = state.settings.turn;
        if (mode === 'none') {
            openChapter(state.book, next, direction > 0 ? 'start' : 'end');
            return;
        }

        var pane = el.pane;
        var leaving = mode === 'fade' ? 'fade-out' : (direction > 0 ? 'anim-out-left' : 'anim-out-right');
        var entering = mode === 'fade' ? 'fade-in' : (direction > 0 ? 'anim-in-right' : 'anim-in-left');

        cancelChapterSwitch();
        pane.classList.add(leaving);
        chapterSwitchTimer = window.setTimeout(function () {
            chapterSwitchTimer = 0;
            openChapter(state.book, next, direction > 0 ? 'start' : 'end').then(function () {
                pane.classList.remove(leaving);
                pane.classList.add(entering);
                window.setTimeout(function () { pane.classList.remove(entering); }, 270);
            });
        }, mode === 'fade' ? 150 : 170);
    }

    /* ------------------------------------------------------------ gestures */

    function onPointerDown(event) {
        // In continuous mode the pane is a real scroller; let Android pan it
        // instead of capturing the pointer for a page turn.
        if (flowMode() === 'scroll') return;
        if (event.pointerType === 'mouse' && event.button !== 0) return;
        if (event.target.closest && event.target.closest('button')) return;
        // A second finger must not replace the gesture in progress. A stale
        // primary gesture (missed pointerup / app switch) is cleared first so
        // the next touch always starts from a clean page.
        if (event.pointerType !== 'mouse' && event.isPrimary === false) return;
        if (drag) cancelDrag();
        if (activeTurn || sweep) abortTurns();
        drag = {
            id: event.pointerId,
            x0: event.clientX,
            y0: event.clientY,
            t0: Date.now(),
            lastAt: Date.now(),
            dx: 0,
            dy: 0,
            axis: null,
            moved: false,
            turn: null
        };
        if (el.stage.setPointerCapture) {
            try { el.stage.setPointerCapture(event.pointerId); } catch (error) { /* ignore */ }
        }
    }

    function dragPage(dx) {
        var direction = dx < 0 ? 1 : -1;
        var target = state.spread + direction;
        if (target < 0 || target >= layout.spreads) return;

        if (!drag.turn || drag.turn.direction !== direction) {
            if (drag.turn) cancelTurn(drag.turn);
            drag.turn = prepareTurn(direction);
        }
        if (!drag.turn) return;
        var fraction = clamp(Math.abs(dx) / layout.pageW, 0, 1);
        setAngle(drag.turn, direction > 0 ? -180 * fraction : -180 + 180 * fraction);
    }

    function onPointerMove(event) {
        if (!drag || event.pointerId !== drag.id) return;
        drag.lastAt = Date.now();
        if (event.pointerType === 'mouse' && event.buttons === 0) {
            cancelDrag();
            return;
        }
        var dx = event.clientX - drag.x0;
        var dy = event.clientY - drag.y0;
        drag.dx = dx;
        drag.dy = dy;

        if (!drag.axis) {
            if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
            drag.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
        }

        if (flowMode() === 'vertical') {
            if (drag.axis !== 'y') return;
            drag.moved = true;
            // A small live lift makes the swipe feel connected to the page;
            // the full transition happens on release.
            el.pane.style.transform = 'translate3d(0,' + clamp(dy * 0.18, -34, 34) + 'px,0)';
            return;
        }
        if (drag.axis !== 'x') return;

        drag.moved = true;
        if (state.settings.turn === 'page' && !reducedMotion()) {
            dragPage(dx);
            return;
        }

        var base = offsetOf(state.spread);
        var span = layout.per * layout.step;
        var travel = clamp(dx, -span * 1.1, span * 1.1);
        var atStart = state.spread === 0 && dx > 0 && !findChapter(state.chapter - 1);
        var atEnd = state.spread === layout.spreads - 1 && dx < 0 && !findChapter(state.chapter + 1);

        if (atStart || atEnd) travel *= 0.3;
        if (state.settings.turn === 'none') travel = 0;

        paint(base + travel, false);
    }

    function onPointerUp(event) {
        if (!drag || event.pointerId !== drag.id) return;
        var gesture = drag;
        drag = null;
        releasePointer(gesture.id);

        if (!gesture.moved) {
            if (flowMode() === 'vertical') {
                var height = window.innerHeight;
                var y = event.clientY / height;
                if (y < 0.24) advance(-1);
                else if (y > 0.76) advance(1);
                else toggleChrome();
                return;
            }
            var width = window.innerWidth;
            var x = event.clientX / width;
            if (x < 0.24) advance(-1);
            else if (x > 0.76) advance(1);
            else toggleChrome();
            return;
        }

        var elapsed = Math.max(1, Date.now() - gesture.t0);
        var speed = Math.abs(gesture.dx) / elapsed;

        if (flowMode() === 'vertical') {
            el.pane.style.transform = '';
            var verticalSpeed = Math.abs(gesture.dy) / elapsed;
            var verticalCommit = Math.abs(gesture.dy) > window.innerHeight * 0.16 || verticalSpeed > 0.5;
            if (verticalCommit) advance(gesture.dy < 0 ? 1 : -1);
            return;
        }

        if (gesture.turn) {
            var turn = gesture.turn;
            var distance = Math.abs(gesture.dx) / Math.max(1, layout.pageW);
            if (distance > 0.22 || speed > 0.5) {
                settleTurn(turn, turn.end, true);
            } else {
                settleTurn(turn, turn.start, false);
            }
            return;
        }

        var span = layout.per * layout.step;
        var commit = Math.abs(gesture.dx) > span * 0.2 || speed > 0.5;
        if (!commit) {
            paint(offsetOf(state.spread), true);
            return;
        }
        if (gesture.dx < 0) advance(1);
        else advance(-1);
    }

    // Some WebView versions deliver touchend without a matching pointerup.
    // Treat that as the end of the drag so a page cannot stay half-turned.
    function onTouchEnd(event) {
        if (!drag || !event.changedTouches || !event.changedTouches.length) return;
        var touch = event.changedTouches[0];
        onPointerUp({ pointerId: drag.id, clientX: touch.clientX, clientY: touch.clientY });
    }

    function releasePointer(id) {
        if (!el.stage.releasePointerCapture) return;
        try { el.stage.releasePointerCapture(id); } catch (error) { /* already released */ }
    }

    function cancelDrag() {
        if (!drag) return;
        var gesture = drag;
        drag = null;
        releasePointer(gesture.id);
        if (flowMode() === 'vertical') {
            el.pane.style.transform = '';
            return;
        }
        if (gesture.turn) {
            cancelTurn(gesture.turn);
        } else if (gesture.moved && state.settings.turn !== 'page') {
            // The slide/fade path moves the live flow without a leaf.
            paint(offsetOf(state.spread), false);
        }
    }

    function onPointerCancel(event) {
        if (!drag) return;
        if (event && event.pointerId !== undefined && event.pointerId !== drag.id) return;
        cancelDrag();
    }

    /* -------------------------------------------------------------- chrome */

    function showChrome(show) {
        if (show) window.clearTimeout(chromeTimer);
        document.body.classList.toggle('chrome-off', !show);
    }

    function toggleChrome() {
        showChrome(document.body.classList.contains('chrome-off'));
    }

    function applyTheme() {
        document.body.setAttribute('data-theme', state.settings.theme);
        var light = state.settings.theme === 'sepia' || state.settings.theme === 'paper';
        var bg = window.getComputedStyle(document.body).getPropertyValue('--bg').trim() || '#0b0d10';
        var meta = document.querySelector('meta[name="theme-color"]');
        if (meta) meta.setAttribute('content', bg);
        if (window.LVChrome && window.LVChrome.bars) {
            try { window.LVChrome.bars(bg, light); } catch (error) { /* older shell */ }
        }
        var swatches = el.themeRow.querySelectorAll('button');
        for (var i = 0; i < swatches.length; i++) {
            swatches[i].setAttribute('aria-pressed', String(swatches[i].getAttribute('data-theme') === state.settings.theme));
        }
    }

    function syncSegments() {
        [['pagesSeg', 'pages'], ['flowSeg', 'flow'], ['turnSeg', 'turn'], ['marginSeg', 'margins']].forEach(function (pair) {
            var buttons = el[pair[0]].querySelectorAll('button');
            for (var i = 0; i < buttons.length; i++) {
                buttons[i].setAttribute('aria-pressed',
                    String(buttons[i].getAttribute('data-value') === state.settings[pair[1]]));
            }
        });
        el.sizeRange.value = state.settings.size;
        el.sizeValue.textContent = state.settings.size;
        el.leadRange.value = Math.round(state.settings.leading * 100);
        el.leadValue.textContent = Number(state.settings.leading).toFixed(2);
    }

    /* -------------------------------------------------------------- sheets */

    function openSheet(id) {
        closeSheets(true);
        // A sheet always wins: the fetch pill steps aside instead of sitting
        // on the dimmed page behind it.
        hideFetchChip(true);
        openSheetId = id;
        var sheet = el[id];
        sheet.classList.add('open');
        sheet.setAttribute('aria-hidden', 'false');
        el.backdrop.hidden = false;
        window.requestAnimationFrame(function () { el.backdrop.classList.add('show'); });
        if (id === 'contentsSheet') renderChapterList();
        if (id === 'booksSheet') renderBookList();
    }

    function closeSheets(instant) {
        if (openSheetId) {
            var sheet = el[openSheetId];
            sheet.classList.remove('open');
            sheet.setAttribute('aria-hidden', 'true');
        }
        openSheetId = null;
        el.backdrop.classList.remove('show');
        if (instant) {
            el.backdrop.hidden = true;
        } else {
            window.setTimeout(function () { el.backdrop.hidden = true; }, 220);
        }
    }

    function renderChapterList() {
        var meta = book();
        var rows = list();
        var html = '';
        var localIds = (library && library.downloaded) || {};
        rows.forEach(function (row) {
            var current = row.n === state.chapter;
            var id = state.book + ':' + row.n;
            var pending = !localIds[id];
            var isNew = !pending && !state.seen[id];
            html += '<button class="chapter-row' + (current ? ' current' : '') +
                (pending ? ' pending' : '') + '" data-goto="' + row.n + '">' +
                '<span class="num">' + esc(meta.unit) + ' ' + pad(row.n) + '</span>' +
                '<span class="name">' + esc(row.title) + '</span>' +
                (isNew ? '<span class="badge">NEW</span>' : (pending ? '<span class="badge pending">LATER</span>' : '')) +
                '</button>';
        });
        el.chapterList.innerHTML = html || '<p class="sync-note">No chapters yet.</p>';
    }

    function renderBookList() {
        var live = availableNovels();
        var html = '';
        live.forEach(function (item) {
            var rows = catalog[item.id] || [];
            var place = state.places[item.id] || {};
            var last = rows[rows.length - 1].n;
            var label = item.unit + ' ' + pad(Math.min(place.chapter || 1, last)) + ' OF ' + rows.length;
            if (item.kind) label += ' \u00b7 ' + item.kind;
            html += '<button class="book-row" data-book="' + item.id + '"' +
                (item.id === state.book ? ' aria-current="true"' : '') + '>' +
                '<span class="book-row-name">' + esc(item.title.toUpperCase()) + '</span>' +
                '<span class="book-row-meta">' + esc(label) + '</span>' +
                '</button>';
        });
        el.bookList.innerHTML = html || '<p class="sync-note">No novels have chapters yet.</p>';
        el.switchBookBtn.hidden = live.length < 2;
    }

    /* ------------------------------------------------------------ sync */

    function setSyncNote(text) {
        el.syncNote.textContent = text;
    }

    function normalizeIndex(index) {
        if (!index || !Array.isArray(index.novels)) return null;
        var found = [];
        var chapters = {};
        index.novels.forEach(function (item) {
            if (!item || typeof item.id !== 'string') return;
            var id = item.id;
            var rows = (index.chapters && index.chapters[id]) || [];
            if (!Array.isArray(rows)) rows = [];
            found.push({
                id: id,
                title: String(item.title || id),
                short: String(item.short || item.title || id).toUpperCase(),
                unit: String(item.unit || 'CHAPTER').toUpperCase(),
                prefix: String(item.prefix || 'chapter-'),
                kind: String(item.kind || '').toUpperCase(),
                order: Number(item.order) || 99
            });
            chapters[id] = rows.filter(function (row) {
                return row && Number(row.n) > 0 && typeof row.file === 'string';
            }).map(function (row) {
                return {
                    n: Number(row.n),
                    file: String(row.file),
                    title: String(row.title || ''),
                    bytes: Number(row.bytes) || 0,
                    sha1: String(row.sha1 || '')
                };
            }).sort(function (a, b) { return a.n - b.n; });
        });
        found.sort(byOrder);
        return { novels: found, chapters: chapters };
    }

    function applyLibrary(snapshotData) {
        library = snapshotData || null;
        novels = (snapshotData && Array.isArray(snapshotData.novels)) ? snapshotData.novels.slice() : [];
        catalog = {};
        novels.forEach(function (item) {
            var rows = (snapshotData && snapshotData.chapters && snapshotData.chapters[item.id]) || [];
            catalog[item.id] = rows.slice();
        });
    }

    function applyDownload(job, raw) {
        var key = job.book + ':' + job.n;
        var meta = null;
        for (var i = 0; i < novels.length; i++) if (novels[i].id === job.book) meta = novels[i];
        var title = job.title || titleOf(raw) || ((meta ? meta.unit : 'CHAPTER') + ' ' + pad(job.n));
        var record = {
            id: key,
            book: job.book,
            n: job.n,
            title: title,
            text: raw,
            bytes: byteLength(raw),
            sha1: job.sha1 || '',
            at: Date.now()
        };
        return libraryPut(record).then(function (ok) {
            return ok ? record : null;
        });
    }

    function byteLength(text) {
        try {
            return new Blob([text]).size;
        } catch (error) {
            return text.length;
        }
    }

    function downloadChapter(job) {
        var key = job.book + ':' + job.n;
        var file = job.file || chapterFile(job.book, job.n);
        return libraryGet(key).then(function (existing) {
            return getText('/net/chapters/' + job.book + '/' + encodeURIComponent(file)).then(function (raw) {
                if (!raw || !raw.trim()) throw new Error('empty chapter');
                if (job.bytes && byteLength(raw) !== job.bytes) {
                    return getText('/net/chapters/' + job.book + '/' + encodeURIComponent(file)).then(function (second) {
                        if (!second || !second.trim()) throw new Error('empty chapter');
                        return applyDownload(job, second);
                    });
                }
                return applyDownload(job, raw);
            }).then(function (record) {
                if (!record) throw new Error('could not store chapter');
                return existing ? 'updated' : 'added';
            });
        });
    }

    function reportProgress(done, total) {
        if (!el.library.hidden && total > 0) {
            el.libraryBody.textContent = 'Downloading chapter ' + Math.min(done + 1, total) + ' of ' + total + '\u2026';
            el.libraryBar.style.width = Math.round((done / total) * 100) + '%';
        }
        if (total > 0) {
            showFetchChip(total === 1
                ? 'Fetching new chapter\u2026'
                : 'Fetching chapter ' + Math.min(done + 1, total) + ' of ' + total + '\u2026');
        }
    }

    function commitLibrary(parsed, previous, stats, removedIds) {
        var previousDownloaded = (previous && previous.downloaded) || {};
        var oldIds = {};
        Object.keys(previousDownloaded).forEach(function (key) { oldIds[key] = previousDownloaded[key]; });

        return libraryKeys().then(function (keys) {
            var have = {};
            keys.forEach(function (key) { have[key] = true; });

            // Rebuilt, not patched: a novel that left the index must not linger
            // in memory and keep answering for a book that no longer exists.
            var nextCatalog = {};
            var downloaded = {};
            parsed.novels.forEach(function (item) {
                nextCatalog[item.id] = (parsed.chapters[item.id] || []).slice();
                nextCatalog[item.id].forEach(function (entry) {
                    var key = item.id + ':' + entry.n;
                    // Only a chapter that is really on the device is recorded as
                    // downloaded, so a failed first fetch is retried next check.
                    if (have[key]) downloaded[key] = { sha1: entry.sha1, bytes: entry.bytes };
                });
            });
            catalog = nextCatalog;

            var firstSync = !previous || !previous.chapters || !Object.keys(previous.chapters).length;
            Object.keys(catalog).forEach(function (id) {
                catalog[id].forEach(function (entry) {
                    var key = id + ':' + entry.n;
                    if (firstSync || !oldIds[key]) {
                        if (firstSync) state.seen[key] = 1;
                        else delete state.seen[key];
                    }
                });
            });

            novels = parsed.novels;
            library = {
                version: 2,
                at: Date.now(),
                novels: novels,
                chapters: catalog,
                downloaded: downloaded
            };
            Object.keys(state.seen).forEach(function (key) {
                var parts = key.split(':');
                if (!catalog[parts[0]] || !findChapter(Number(parts[1]), parts[0])) delete state.seen[key];
            });

            return metaPut('library', library).then(function () {
                store();
                return {
                    added: stats.added,
                    updated: stats.updated,
                    failed: stats.failed,
                    removed: removedIds,
                    total: chapterTotal()
                };
            });
        });
    }

    function reconcile(index) {
        var parsed = normalizeIndex(index);
        if (!parsed) return Promise.reject(new Error('bad index'));
        // A deploy that publishes an empty catalogue must not empty the shelf.
        var incomingCount = 0;
        if (parsed.novels.length) {
            parsed.novels.forEach(function (item) {
                incomingCount += (parsed.chapters[item.id] || []).length;
            });
        }
        if (chapterTotal() > 0 && (!parsed.novels.length || !incomingCount)) {
            return Promise.reject(new Error('empty index'));
        }

        var previous = library || { novels: [], chapters: {}, downloaded: {} };
        var previousDownloaded = previous.downloaded || {};
        var incoming = {};
        parsed.novels.forEach(function (item) {
            (parsed.chapters[item.id] || []).forEach(function (entry) {
                incoming[item.id + ':' + entry.n] = entry;
            });
        });

        var removed = [];
        Object.keys(previousDownloaded).forEach(function (key) {
            if (!incoming[key]) removed.push(key);
        });
        Object.keys(previous.chapters || {}).forEach(function (id) {
            (previous.chapters[id] || []).forEach(function (entry) {
                var key = id + ':' + entry.n;
                if (!incoming[key] && removed.indexOf(key) < 0) removed.push(key);
            });
        });

        var jobs = [];
        Object.keys(incoming).forEach(function (key) {
            var entry = incoming[key];
            var local = previousDownloaded[key];
            if (!local || (entry.sha1 && local.sha1 !== entry.sha1) ||
                (entry.bytes && local.bytes !== entry.bytes)) {
                jobs.push({
                    book: key.slice(0, key.indexOf(':')),
                    n: entry.n,
                    file: entry.file,
                    title: entry.title,
                    bytes: entry.bytes,
                    sha1: entry.sha1
                });
            }
        });

        return libraryDelete(removed).then(function () {
            removed.forEach(function (key) { delete state.seen[key]; });
            var added = 0;
            var updated = 0;
            var failed = 0;
            var done = 0;

            reportProgress(0, jobs.length);
            return jobs.reduce(function (chain, job) {
                return chain.then(function () {
                    return downloadChapter(job).then(function (outcome) {
                        if (outcome === 'added') added++;
                        else updated++;
                    }).catch(function () {
                        failed++;
                    }).then(function () {
                        done++;
                        reportProgress(done, jobs.length);
                    });
                });
            }, Promise.resolve()).then(function () {
                return commitLibrary(parsed, previous, { added: added, updated: updated, failed: failed },
                    removed.length);
            });
        });
    }

    function finishSync(result, manual) {
        if (result.failed) {
            if (loaded) setSyncNote('Could not reach the site \u00b7 showing what is on this device.');
            else if (manual) setSyncNote('Could not reach the site.');
            if (!loaded && !chapterTotal()) {
                showLibrary(result.missingIndex ? {
                    title: 'The chapter list is not live yet',
                    body: 'The site has not published chapters/index.json. Publish it once and the library fills itself in.',
                    retry: true,
                    progress: false
                } : {
                    title: 'Could not reach the library',
                    body: 'Check the connection. The reader will keep trying on its own.',
                    retry: true,
                    progress: false
                });
            }
            return;
        }

        var total = chapterTotal();
        if (!total) {
            setSyncNote('No chapters published yet.');
            if (!loaded) {
                showLibrary({
                    title: 'No chapters yet',
                    body: 'The novels are listed, but nothing is published. This screen checks again on its own.',
                    retry: true,
                    progress: false
                });
            }
            return;
        }

        if (!el.library.hidden) {
            holdLibrary(LIBRARY_HOLD_MS);
            el.libraryBody.textContent = total + (total === 1 ? ' chapter ready' : ' chapters ready');
        }
        var parts = [];
        if (result.added) parts.push(result.added + (result.added === 1 ? ' new chapter' : ' new chapters'));
        if (result.updated) parts.push(result.updated + ' updated');
        if (result.removed) parts.push(result.removed + ' removed');
        if (result.failed) parts.push(result.failed + ' could not download');
        var note = parts.length ? parts.join(' \u00b7 ') : 'Up to date';
        setSyncNote(note + ' \u00b7 ' + total + ' chapters on this device.');

        if (result.added || result.updated) toast(parts.join(' \u00b7 '));
        // Removals change the list too, so it is refreshed on every check.
        renderChapterList();
        refreshCoda();
        renderBookList();

        // First successful check with nothing open: start reading. If the open
        // chapter was removed, settle on the closest one that still exists.
        if (!loaded) {
            openFirst();
            return;
        }
        var rows = list(state.book);
        if (!rows.length) {
            openFirst();
        } else if (!findChapter(state.chapter, state.book)) {
            openChapter(state.book, nearestChapter(state.chapter, state.book), 'end');
        }
    }

    function syncLibrary(options) {
        options = options || {};
        if (syncing) return syncing;
        if (!ready) return Promise.resolve({ deferred: true });
        if (!state.onboarded) return Promise.resolve({ deferred: true });

        var manual = Boolean(options.manual);
        if (manual) {
            el.syncBtn.disabled = true;
            el.syncBtn.textContent = 'CHECKING\u2026';
            setSyncNote('Checking the site\u2026');
        }

        lastSyncAt = Date.now();
        // Only the check made when the app opens gets the "Checking…" pill;
        // the quiet 60-second re-checks stay silent unless they download.
        if (!manual && options.boot) {
            window.clearTimeout(fetchChipTimer);
            fetchChipTimer = window.setTimeout(function () {
                showFetchChip('Checking for new chapters\u2026');
            }, 700);
        }
        if (!loaded && !el.library.hidden) {
            el.libraryTitle.textContent = 'Downloading the library';
            el.libraryBody.textContent = 'Checking the site\u2026';
            el.libraryRetry.hidden = true;
            el.libraryTrack.hidden = false;
        }

        syncing = getText('/net/chapters/index.json')
            .then(function (raw) { return reconcile(JSON.parse(raw)); })
            .then(function (result) {
                syncing = null;
                if (manual) {
                    el.syncBtn.disabled = false;
                    el.syncBtn.textContent = 'CHECK FOR NEW CHAPTERS';
                }
                hideFetchChip();
                finishSync(result, manual);
                return result;
            }, function (error) {
                syncing = null;
                if (manual) {
                    el.syncBtn.disabled = false;
                    el.syncBtn.textContent = 'CHECK FOR NEW CHAPTERS';
                }
                var missing = /HTTP 404/.test(String(error && error.message));
                hideFetchChip();
                finishSync({ failed: true, missingIndex: missing }, manual);
                return { failed: true, missingIndex: missing };
            });

        return syncing;
    }

    function openFirst() {
        var live = availableNovels();
        if (!live.length) return Promise.resolve(false);
        var pick = live[0];
        for (var i = 0; i < live.length; i++) {
            if (live[i].id === state.book) pick = live[i];
        }
        state.book = pick.id;
        var place = state.places[pick.id] || {};
        return openChapter(pick.id, place.chapter || 1, 'resume');
    }

    /* --------------------------------------------------------- permissions */

    function nativeChromeAvailable() {
        return Boolean(window.LVChrome && typeof window.LVChrome.canInstallUpdates === 'function');
    }

    function nativeValue(name, fallback) {
        try {
            if (window.LVChrome && typeof window.LVChrome[name] === 'function') {
                return window.LVChrome[name]();
            }
        } catch (error) { /* a browser preview has no Android bridge */ }
        return fallback;
    }

    function installAllowed() {
        if (!nativeChromeAvailable()) return true;
        return Boolean(nativeValue('canInstallUpdates', true));
    }

    function networkOnline() {
        if (!nativeChromeAvailable()) return navigator.onLine !== false;
        return Boolean(nativeValue('isOnline', navigator.onLine !== false));
    }

    function refreshPermissionSetup() {
        if (!el.setup || el.setup.hidden) return;
        var allowed = installAllowed();
        var online = networkOnline();
        el.setupInstallStatus.textContent = allowed ? 'Allowed' : 'Not allowed yet';
        el.setupInstallBtn.disabled = allowed;
        el.setupInstallBtn.textContent = allowed ? 'ALLOWED' : 'ALLOW';
        el.setupInstallBtn.classList.toggle('primary', !allowed);
        el.setupNetworkStatus.textContent = online ? 'Connected' : 'Offline \u2014 open network settings';
        el.setupNetworkBtn.hidden = online;
        el.setupContinue.textContent = allowed ? 'CONTINUE' : 'CONTINUE WITHOUT AUTO-UPDATE';
        el.setupContinue.classList.toggle('setup-continue-ghost', !allowed);
        el.setupSkip.hidden = allowed;
    }

    function permissionSetupNeeded() {
        if (!nativeChromeAvailable() || state.permissionOptOut) return false;
        // Show once even when installs are already allowed, so the network
        // row is acknowledged. If installs are blocked, keep offering it on
        // later openings unless the reader explicitly opted out.
        return !state.permissionSeen || !installAllowed();
    }

    function showPermissionSetup() {
        if (!nativeChromeAvailable()) {
            toast('Permissions are managed by Android in the installed app.');
            return;
        }
        hideCoach();
        el.setup.hidden = false;
        refreshPermissionSetup();
    }

    function closePermissionSetup(mode) {
        el.setup.hidden = true;
        if (mode === 'continue') {
            state.permissionSeen = true;
            state.permissionOptOut = !installAllowed();
        }
        store();
        if (!state.onboarded && el.onboard.hidden) showOnboarding();
        maybeShowCoach();
    }

    function showCoach() {
        if (!el.coach) return;
        if (el.coachBookName) {
            el.coachBookName.textContent = state.book && book().short ? book().short : 'the novel name';
        }
        if (el.coachChapterName) {
            el.coachChapterName.textContent = state.chapter
                ? book().unit + ' ' + pad(state.chapter) : 'the chapter name';
        }
        coachVisible = true;
        el.coach.hidden = false;
        document.body.classList.add('coaching');
        showChrome(true);
        window.clearTimeout(chromeTimer);
    }

    function maybeShowCoach() {
        if (!coachPending || !loaded || !el.library.hidden || !el.setup.hidden) return;
        coachPending = false;
        showCoach();
    }

    function hideCoach() {
        if (!coachVisible) return;
        coachVisible = false;
        el.coach.hidden = true;
        document.body.classList.remove('coaching');
        if (!state.coachSeen) {
            state.coachSeen = true;
            store();
        }
        window.clearTimeout(chromeTimer);
        chromeTimer = window.setTimeout(function () {
            if (!openSheetId && !coachVisible) showChrome(false);
        }, 2600);
    }

    /* ------------------------------------------------------------ onboarding */

    var onboardStep = 0;
    var ONBOARD = [
        {
            kicker: 'LATTICEVEIL READER',
            art: 'book',
            title: 'The whole shelf,\none quiet place.',
            body: 'Every novel on the site is here \u2014 and the ones still being written arrive the day their first chapter does.'
        },
        {
            kicker: 'FINDING YOUR PLACE',
            art: 'nav',
            title: 'The top bar\nis the map.',
            body: 'Tap the novel name to switch books. Tap the chapter name or the menu button to jump to any chapter. Both stay at the top of every page.',
            demo: '<div class="tour-bar">' +
                '<span class="tour-menu"><i></i><i></i><i></i></span>' +
                '<div class="tour-center">' +
                '<span class="tour-target"><b data-demo-book>NOVEL</b><small>SWITCH NOVEL</small></span>' +
                '<i class="tour-dot"></i>' +
                '<span class="tour-target"><b data-demo-chapter>CHAPTER 01</b><small>CHOOSE CHAPTER</small></span>' +
                '</div>' +
                '<span class="tour-aa">Aa</span>' +
                '</div>' +
                '<div class="tour-caption">Tap a title to open its list</div>'
        },
        {
            kicker: 'TURNING',
            art: 'swipe',
            title: 'Pages that\nturn like paper.',
            body: 'Swipe and the sheet lifts and swings with its shadow. Tap the left and right edges to turn; the middle brings the header back.'
        },
        {
            kicker: 'DISPLAY',
            art: 'pages',
            title: 'One page\nor two.',
            body: 'A phone reads one page at a time. A tablet opens a spread, like a book held open. Under Aa, choose horizontal or vertical page turns, or continuous scroll, along with text size, spacing, margins and theme.'
        },
        {
            kicker: 'LIBRARY',
            art: 'sync',
            title: 'Always\ncurrent.',
            body: 'Every time you open the app \u2014 and every 15 minutes while reading \u2014 it checks for new chapters and edits. New builds can download and open Android\u2019s installer automatically, so the reader stays current.'
        }
    ];

    function showOnboarding() {
        hideCoach();
        onboardStep = 0;
        el.onboard.hidden = false;
        document.body.classList.add('onboarding');
        showChrome(false);
        renderOnboarding();
    }

    function renderOnboarding() {
        var slide = ONBOARD[onboardStep];
        el.onboardArt.className = 'onboard-art art-' + slide.art;
        el.onboardKicker.textContent = slide.kicker;
        el.onboardTitle.textContent = slide.title;
        el.onboardBody.textContent = slide.body;
        el.onboardDemo.innerHTML = slide.demo || '';
        el.onboardDemo.hidden = !slide.demo;
        if (slide.demo) {
            var demoBook = el.onboardDemo.querySelector('[data-demo-book]');
            var demoChapter = el.onboardDemo.querySelector('[data-demo-chapter]');
            if (demoBook) demoBook.textContent = state.book && book().short ? book().short : 'NOVEL';
            if (demoChapter) {
                demoChapter.textContent = state.chapter
                    ? book().unit + ' ' + pad(state.chapter) : 'CHAPTER';
            }
        }
        el.onboardNext.textContent = onboardStep === ONBOARD.length - 1 ? 'START READING' : 'NEXT';
        el.onboardSkip.hidden = onboardStep === ONBOARD.length - 1;

        var dots = '';
        for (var i = 0; i < ONBOARD.length; i++) {
            dots += '<button class="dot' + (i === onboardStep ? ' on' : '') +
                '" data-step="' + i + '" aria-label="Step ' + (i + 1) + '"></button>';
        }
        el.onboardDots.innerHTML = dots;
    }

    function advanceOnboarding() {
        if (onboardStep < ONBOARD.length - 1) {
            onboardStep++;
            renderOnboarding();
            return;
        }
        finishOnboarding();
    }

    function finishOnboarding() {
        el.onboard.hidden = true;
        document.body.classList.remove('onboarding');
        // The download screen was behind the tour; its clock starts now.
        if (!el.library.hidden) libraryShownAt = Date.now();
        if (!state.onboarded) {
            state.onboarded = true;
            store();
        }
        coachPending = true;
        maybeShowCoach();
        window.clearTimeout(chromeTimer);
        // The first download starts when the tour is done, so it is visible
        // instead of happening behind the welcome screens.
        syncLibrary({ boot: true });
    }

    /* --------------------------------------------------------------- wiring */

    function assignDataset(seg, key, relayoutNeeded) {
        seg.addEventListener('click', function (event) {
            var button = event.target.closest('button[data-value]');
            if (!button) return;
            if (key === 'flow') rememberPlace();
            state.settings[key] = button.getAttribute('data-value');
            syncSegments();
            store();
            if (relayoutNeeded) relayout();
        });
    }

    function bind() {
        el.stage.addEventListener('pointerdown', onPointerDown);
        el.stage.addEventListener('pointermove', onPointerMove);
        el.stage.addEventListener('pointerup', onPointerUp);
        el.stage.addEventListener('pointercancel', onPointerCancel);
        el.stage.addEventListener('lostpointercapture', onPointerCancel);
        el.stage.addEventListener('touchend', onTouchEnd, { passive: true });
        el.stage.addEventListener('touchcancel', onPointerCancel, { passive: true });
        // If pointer capture or the stage listener is lost (some Android
        // WebViews, or a finger released outside the WebView), the window still
        // gets the final event and can settle the gesture.
        window.addEventListener('pointerup', onPointerUp);
        window.addEventListener('pointercancel', onPointerCancel);

        el.stage.addEventListener('click', function (event) {
            var target = event.target.closest('[data-goto]');
            if (!target) return;
            openChapter(state.book, Number(target.getAttribute('data-goto')), 'start');
        });

        el.pane.addEventListener('scroll', function () {
            if (!loaded || flowMode() !== 'scroll') return;
            lastRatio = scrollRatio();
            updateChrome();
            rememberPlace();
        }, { passive: true });

        el.prevBtn.addEventListener('click', function () { advance(-1); });
        el.nextBtn.addEventListener('click', function () { advance(1); });

        el.menuBtn.addEventListener('click', function () { hideCoach(); openSheet('contentsSheet'); });
        el.displayBtn.addEventListener('click', function () { hideCoach(); openSheet('displaySheet'); });
        el.bookBtn.addEventListener('click', function () { hideCoach(); openSheet('booksSheet'); });
        el.chapterLabel.addEventListener('click', function () { hideCoach(); openSheet('contentsSheet'); });
        el.permissionsBtn.addEventListener('click', function () {
            closeSheets();
            showPermissionSetup();
        });
        el.coachClose.addEventListener('click', hideCoach);
        el.coachDone.addEventListener('click', hideCoach);
        el.setupInstallBtn.addEventListener('click', function () {
            nativeValue('openUpdateInstallSettings', null);
            window.setTimeout(refreshPermissionSetup, 250);
        });
        el.setupNetworkBtn.addEventListener('click', function () {
            nativeValue('openNetworkSettings', null);
            window.setTimeout(refreshPermissionSetup, 250);
        });
        el.setupContinue.addEventListener('click', function () {
            closePermissionSetup('continue');
        });
        el.setupSkip.addEventListener('click', closePermissionSetup);
        el.switchBookBtn.addEventListener('click', function () { openSheet('booksSheet'); });
        el.tourBtn.addEventListener('click', function () {
            closeSheets();
            showOnboarding();
        });
        el.libraryRetry.addEventListener('click', function () {
            el.libraryRetry.hidden = true;
            syncLibrary({ manual: true });
        });

        el.backdrop.addEventListener('click', function () { closeSheets(); });
        document.querySelectorAll('[data-close]').forEach(function (button) {
            button.addEventListener('click', function () { closeSheets(); });
        });

        el.chapterList.addEventListener('click', function (event) {
            var row = event.target.closest('.chapter-row');
            if (!row) return;
            closeSheets();
            openChapter(state.book, Number(row.getAttribute('data-goto')), 'start');
        });

        el.booksSheet.addEventListener('click', function (event) {
            var row = event.target.closest('.book-row');
            if (!row) return;
            var which = row.getAttribute('data-book');
            if (!which || which === state.book) { closeSheets(); return; }
            closeSheets();
            var place = state.places[which] || { chapter: 1, ratio: 0 };
            openChapter(which, nearestChapter(place.chapter || 1, which), 'resume');
        });

        assignDataset(el.pagesSeg, 'pages', true);
        assignDataset(el.flowSeg, 'flow', true);
        assignDataset(el.turnSeg, 'turn', false);
        assignDataset(el.marginSeg, 'margins', true);

        el.sizeRange.addEventListener('input', function () {
            state.settings.size = Number(el.sizeRange.value);
            el.sizeValue.textContent = state.settings.size;
            relayout();
            store();
        });

        el.leadRange.addEventListener('input', function () {
            state.settings.leading = Number(el.leadRange.value) / 100;
            el.leadValue.textContent = Number(state.settings.leading).toFixed(2);
            relayout();
            store();
        });

        el.themeRow.addEventListener('click', function (event) {
            var button = event.target.closest('button[data-theme]');
            if (!button) return;
            state.settings.theme = button.getAttribute('data-theme');
            applyTheme();
            store();
        });

        el.syncBtn.addEventListener('click', function () { syncLibrary({ manual: true }); });

        el.onboardNext.addEventListener('click', advanceOnboarding);
        el.onboardSkip.addEventListener('click', finishOnboarding);
        el.onboardDots.addEventListener('click', function (event) {
            var dot = event.target.closest('.dot');
            if (!dot) return;
            onboardStep = Number(dot.getAttribute('data-step')) || 0;
            renderOnboarding();
        });

        var resizeTimer = 0;
        window.addEventListener('resize', function () {
            window.clearTimeout(resizeTimer);
            resizeTimer = window.setTimeout(relayout, 120);
        });
        window.addEventListener('orientationchange', function () {
            window.setTimeout(relayout, 260);
        });
        if (window.visualViewport) {
            window.visualViewport.addEventListener('resize', function () {
                window.clearTimeout(resizeTimer);
                resizeTimer = window.setTimeout(relayout, 120);
            });
        }
        document.addEventListener('visibilitychange', function () {
            store();
            if (document.visibilityState !== 'visible') {
                hideFetchChip(true);
                cancelDrag();
                abortTurns();
                return;
            }
            if (Date.now() - lastSyncAt > 2000) syncLibrary();
        });
        window.addEventListener('blur', function () {
            cancelDrag();
            abortTurns();
        });
        // Open apps stay current even when left on one page.
        window.setInterval(function () {
            if (document.visibilityState === 'visible') syncLibrary();
        }, SYNC_INTERVAL_MS);
        window.addEventListener('pagehide', function () {
            cancelDrag();
            abortTurns();
            store();
        });
        // Last-resort watchdog for a dropped pointerup or a compositor that
        // never delivers animationend: settle the active turn on time instead
        // of leaving a half-turned leaf in front of future pages.
        window.setInterval(function () {
            var now = Date.now();
            if (activeTurn && activeTurn.deadline && now > activeTurn.deadline) {
                var turn = activeTurn;
                activeTurn = null;
                if (turn.abortCommit === false) cancelTurn(turn);
                else commitTurn(turn);
            }
            if (drag && drag.lastAt && now - drag.lastAt > 6000) cancelDrag();
            if (sweep && sweep.deadline && now > sweep.deadline) settleSweep(sweep);
        }, 750);

        document.addEventListener('keydown', function (event) {
            if (flowMode() === 'scroll') {
                if (event.key === 'ArrowDown' || event.key === 'PageDown') {
                    event.preventDefault();
                    el.pane.scrollTop += Math.round(window.innerHeight * 0.82);
                } else if (event.key === 'ArrowUp' || event.key === 'PageUp') {
                    event.preventDefault();
                    el.pane.scrollTop -= Math.round(window.innerHeight * 0.82);
                }
                return;
            }
            if (flowMode() === 'vertical') {
                if (event.key === 'ArrowDown') advance(1);
                else if (event.key === 'ArrowUp') advance(-1);
                return;
            }
            if (event.key === 'ArrowRight') advance(1);
            else if (event.key === 'ArrowLeft') advance(-1);
        });
    }

    /* ---------------------------------------------------------------- boot */

    window.LVNative = {
        insets: function (top, right, bottom, left) {
            insets = {
                top: Math.max(0, Number(top) || 0),
                right: Math.max(0, Number(right) || 0),
                bottom: Math.max(0, Number(bottom) || 0),
                left: Math.max(0, Number(left) || 0)
            };
            var root = document.documentElement.style;
            root.setProperty('--safe-top', insets.top + 'px');
            root.setProperty('--safe-right', insets.right + 'px');
            root.setProperty('--safe-bottom', insets.bottom + 'px');
            root.setProperty('--safe-left', insets.left + 'px');
            relayout();
        },
        onResume: function () {
            refreshPermissionSetup();
        }
    };

    window.appHandleBack = function () {
        if (!el.setup.hidden) {
            closePermissionSetup();
            return true;
        }
        if (coachVisible) {
            hideCoach();
            return true;
        }
        if (!el.onboard.hidden) {
            if (onboardStep > 0) {
                onboardStep--;
                renderOnboarding();
            } else {
                finishOnboarding();
            }
            return true;
        }
        if (openSheetId) { closeSheets(); return true; }
        if (!el.library.hidden) return false;
        if (document.body.classList.contains('chrome-off')) { showChrome(true); return true; }
        return false;
    };

    window.appSaveNow = function () {
        rememberPlace();
        store();
    };

    window.LVBook = {
        last: {},
        info: function () {
            return {
                layout: layout,
                places: state.places,
                novels: novels,
                catalog: catalog,
                onboarded: state.onboarded,
                loaded: loaded,
                last: window.LVBook.last,
                spread: state.spread,
                chapter: state.chapter,
                book: state.book,
                settings: state.settings,
                viewport: [window.innerWidth, window.innerHeight]
            };
        },
        relayout: relayout,
        goto: function (spread) { goToSpread(spread, false); },
        advance: advance,
        sync: function () { return syncLibrary({ manual: true }); },
        turn: function (direction) { return prepareTurn(direction); },
        onboarding: showOnboarding
    };

    function boot() {
        restore();
        applyTheme();
        syncSegments();
        applyFlow();
        bind();
        document.body.setAttribute('data-book', state.book || 'none');

        if (state.onboarded) {
            showChrome(true);
            if (!state.coachSeen) coachPending = true;
        }
        else if (!permissionSetupNeeded()) showOnboarding();
        if (permissionSetupNeeded()) showPermissionSetup();

        // The catalogue from the last successful check opens instantly; the
        // network check then runs behind it.
        metaGet('library').then(function (saved) {
            if (saved) applyLibrary(saved);
            renderBookList();
            renderChapterList();

            if (state.book && list(state.book).length) {
                var place = state.places[state.book] || {};
                var at = nearestChapter(place.chapter || 1, state.book);
                return openChapter(state.book, at, 'resume').then(function (ok) {
                    if (!ok) return openFirst();
                    return true;
                });
            }
            return openFirst();
        }).then(function (opened) {
            ready = true;
            if (!opened) {
                showLibrary({
                    title: 'Downloading the library',
                    body: 'Chapters are downloaded once, then kept on this device.',
                    progress: true
                });
            }
            if (state.onboarded) syncLibrary({ boot: true });
        }).catch(function () {
            ready = true;
            showLibrary({
                title: 'The library is unavailable',
                body: 'The device storage could not be opened. Reinstalling restores it.',
                retry: false,
                progress: false
            });
        });
    }

    boot();
})();
