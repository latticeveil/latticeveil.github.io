/* LatticeVeil Reader - durable reading position.
 *
 * The reader used to keep its place in a single localStorage key plus a URL
 * query (?chapter=N). On phones either copy can disappear: Android evicts site
 * storage, an installed app opens the bare path, and a fresh tab has no query.
 * This store keeps the position per book in localStorage, IndexedDB and a
 * cookie, reads back the newest copy, and never falls back to chapter 1 while
 * one of them still knows better.
 */
(function () {
    'use strict';

    var RECORD_PREFIX = 'lv_pos_';
    var DB_NAME = 'latticeveil-reader';
    var DB_STORE = 'positions';
    var DB_TIMEOUT = 700;
    var COOKIE_DAYS = 400;
    var LEGACY_MAX_AGE = 400 * 24 * 60 * 60 * 1000;
    var WRITE_DELAY = 350;

    var BOOKS = {
        echoes: {
            id: 'echoes',
            chapterKeys: ['reader_chapter'],
            returnContextKey: 'reader_return_context',
            scrollKeys: [function (n) { return 'reader_scroll_ch' + n; }]
        },
        odyssey: {
            id: 'odyssey',
            chapterKeys: ['orinOdysseyProgress', 'orinOdyssey_chapter'],
            returnContextKey: 'orinOdyssey_return_context',
            scrollKeys: [
                function (n) { return 'orinOdyssey_scroll_ch' + n; },
                function (n) { return 'reader_scroll_ch' + n; }
            ]
        }
    };

    var memory = {};
    var databasePromise = null;
    var pending = null;
    var pendingTimer = null;
    var hooksInstalled = false;
    var currentBook = null;

    function normalizeBook(id) {
        return BOOKS[id] ? id : 'echoes';
    }

    function isFiniteNumber(value) {
        return typeof value === 'number' && isFinite(value);
    }

    function parseChapter(value) {
        var chapter = parseInt(value, 10);
        return chapter > 0 ? chapter : 0;
    }

    function normalizeRecord(raw) {
        if (!raw || typeof raw !== 'object') return null;
        var chapter = parseChapter(raw.chapter);
        if (!chapter) return null;
        return {
            chapter: chapter,
            scroll: Math.max(0, parseInt(raw.scroll, 10) || 0),
            updated: isFiniteNumber(raw.updated) ? raw.updated : 0
        };
    }

    function newest(a, b) {
        if (!a) return b || null;
        if (!b) return a;
        return (b.updated || 0) > (a.updated || 0) ? b : a;
    }

    function readJson(key) {
        try {
            var raw = localStorage.getItem(key);
            if (!raw) return null;
            if (raw.charAt(0) === '{') return JSON.parse(raw);
            return { chapter: parseChapter(raw) };
        } catch (_) {
            return null;
        }
    }

    function storageGet(key) {
        try { return localStorage.getItem(key); } catch (_) { return null; }
    }

    function storageSet(key, value) {
        try { localStorage.setItem(key, String(value)); } catch (_) {}
    }

    function readCookie(name) {
        try {
            var match = document.cookie.match(new RegExp('(^|;\\s*)' + name + '=([^;]*)'));
            return match ? decodeURIComponent(match[2]) : '';
        } catch (_) {
            return '';
        }
    }

    function writeCookie(name, value) {
        try {
            var expires = new Date(Date.now() + COOKIE_DAYS * 24 * 60 * 60 * 1000).toUTCString();
            document.cookie = name + '=' + encodeURIComponent(value) +
                '; expires=' + expires + '; path=/; SameSite=Lax';
        } catch (_) {}
    }

    function cookieRecord(book) {
        var raw = readCookie(RECORD_PREFIX + book);
        if (!raw) return null;
        var parts = raw.split('.');
        if (parts.length < 3) return null;
        return normalizeRecord({
            chapter: parts[0],
            scroll: parts[1],
            updated: parseInt(parts[2], 10) || 0
        });
    }

    function legacyScroll(def, chapter) {
        for (var i = 0; i < def.scrollKeys.length; i += 1) {
            var value = parseInt(storageGet(def.scrollKeys[i](chapter)) || '', 10);
            if (value > 0) return value;
        }
        return 0;
    }

    function legacyRecord(book) {
        var def = BOOKS[book];
        var now = Date.now();
        var best = null;

        def.chapterKeys.forEach(function (key) {
            var chapter = parseChapter(storageGet(key));
            if (!chapter) return;
            best = newest(best, {
                chapter: chapter,
                scroll: legacyScroll(def, chapter),
                updated: now - 1
            });
        });

        var context = readJson(def.returnContextKey);
        var contextChapter = context ? parseChapter(context.chapter) : 0;
        if (contextChapter) {
            var when = parseInt(context.timestamp, 10) || 0;
            if (now - when < LEGACY_MAX_AGE) {
                best = newest(best, {
                    chapter: contextChapter,
                    scroll: Math.max(0, parseInt(context.scroll, 10) || 0),
                    updated: when
                });
            }
        }

        return best;
    }

    function localRecord(book) {
        var stored = normalizeRecord(readJson(RECORD_PREFIX + book));
        return newest(newest(stored, cookieRecord(book)), legacyRecord(book));
    }

    function mirror(book, record) {
        var def = BOOKS[book];
        storageSet(RECORD_PREFIX + book, JSON.stringify(record));
        def.chapterKeys.forEach(function (key) { storageSet(key, record.chapter); });
        def.scrollKeys.forEach(function (key) { storageSet(key(record.chapter), record.scroll); });
        writeCookie(RECORD_PREFIX + book, record.chapter + '.' + record.scroll + '.' + record.updated);
    }

    function openDatabase() {
        if (databasePromise) return databasePromise;
        databasePromise = new Promise(function (resolve) {
            var settled = false;
            var finish = function (value) {
                if (settled) return;
                settled = true;
                resolve(value);
            };

            if (typeof indexedDB === 'undefined' || !indexedDB) {
                finish(null);
                return;
            }

            try {
                var request = indexedDB.open(DB_NAME, 1);
                request.onupgradeneeded = function () {
                    var db = request.result;
                    if (!db.objectStoreNames.contains(DB_STORE)) db.createObjectStore(DB_STORE);
                };
                request.onsuccess = function () { finish(request.result); };
                request.onerror = function () { finish(null); };
                request.onblocked = function () { finish(null); };
                setTimeout(function () { finish(null); }, DB_TIMEOUT * 2);
            } catch (_) {
                finish(null);
            }
        });
        return databasePromise;
    }

    function readDatabase(book) {
        return openDatabase().then(function (db) {
            if (!db) return null;
            return new Promise(function (resolve) {
                try {
                    var request = db.transaction(DB_STORE, 'readonly').objectStore(DB_STORE).get(book);
                    request.onsuccess = function () { resolve(normalizeRecord(request.result)); };
                    request.onerror = function () { resolve(null); };
                } catch (_) {
                    resolve(null);
                }
            });
        }).catch(function () { return null; });
    }

    function writeDatabase(book, record) {
        return openDatabase().then(function (db) {
            if (!db) return;
            try {
                db.transaction(DB_STORE, 'readwrite').objectStore(DB_STORE).put(record, book);
            } catch (_) {}
        }).catch(function () {});
    }

    function timeout(ms) {
        return new Promise(function (resolve) { setTimeout(function () { resolve(null); }, ms); });
    }

    function bookId(rawBook) {
        if (rawBook && BOOKS[rawBook]) return rawBook;
        return currentBook || detectBook() || 'echoes';
    }

    function detectBook() {
        try {
            var attr = document.body && document.body.dataset ? document.body.dataset.book : '';
            if (attr && BOOKS[attr]) return attr;
            var path = (window.location.pathname || '').toLowerCase();
            if (path.indexOf('odyssey') !== -1) return 'odyssey';
            if (path.indexOf('echoes') !== -1) return 'echoes';
        } catch (_) {}
        return null;
    }

    function get(rawBook) {
        var book = bookId(rawBook);
        var record = newest(memory[book], localRecord(book));
        if (record) memory[book] = record;
        return record;
    }

    function load(rawBook) {
        var book = bookId(rawBook);
        var local = get(book);
        return Promise.race([readDatabase(book), timeout(DB_TIMEOUT)]).then(function (stored) {
            var best = newest(local, normalizeRecord(stored));
            if (best) {
                memory[book] = best;
                mirror(book, best);
            }
            return best;
        });
    }

    function set(rawBook, chapterNum, scrollValue) {
        var book = bookId(rawBook);
        var chapter = Math.max(1, parseChapter(chapterNum) || 1);
        var record = {
            chapter: chapter,
            scroll: Math.max(0, parseInt(scrollValue, 10) || 0),
            updated: Date.now()
        };
        memory[book] = record;
        mirror(book, record);
        writeDatabase(book, record);
        return record;
    }

    function flush() {
        if (!pendingTimer || !pending) {
            pendingTimer = null;
            return;
        }
        clearTimeout(pendingTimer);
        pendingTimer = null;
        var snapshot = pending;
        pending = null;
        set(snapshot.book, snapshot.chapter, snapshot.scroll);
    }

    function queue(rawBook, chapterNum, scrollValue) {
        pending = {
            book: bookId(rawBook),
            chapter: chapterNum,
            scroll: scrollValue
        };
        if (!hooksInstalled) installHooks();
        if (pendingTimer) return;
        pendingTimer = setTimeout(flush, WRITE_DELAY);
    }

    function installHooks() {
        if (hooksInstalled) return;
        hooksInstalled = true;
        try {
            window.addEventListener('pagehide', flush);
            window.addEventListener('beforeunload', flush);
            window.addEventListener('freeze', flush);
            document.addEventListener('visibilitychange', function () {
                if (document.visibilityState === 'hidden') flush();
            });
        } catch (_) {}
    }

    function scrollKey(chapterNum, rawBook) {
        var book = bookId(rawBook);
        var chapter = Math.max(1, parseChapter(chapterNum) || 1);
        return BOOKS[book].scrollKeys[0](chapter);
    }

    window.LVPosition = {
        books: Object.keys(BOOKS),
        book: detectBook,
        use: function (id) {
            currentBook = normalizeBook(id);
            return currentBook;
        },
        get: get,
        load: load,
        set: set,
        queue: queue,
        flush: flush,
        scrollKey: scrollKey
    };

    try {
        currentBook = detectBook();
    } catch (_) {}
})();
