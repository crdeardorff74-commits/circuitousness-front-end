/**
 * Audience tag (added 2026-12-08).
 *
 * Lets the admin stats tell general traffic apart from people the owner
 * invited personally. A link handed to family or friends carries
 * `?aud=<tag>` (e.g. `?aud=fam`, `?aud=friend`); everything this browser
 * does from then on is stamped with that tag on the tracking POSTs.
 *
 *  - STICKY per browser: the tag persists to localStorage, so later loads
 *    without the query (bookmarks, reloads, an installed PWA on Android /
 *    desktop, which share the browser's storage) keep it.
 *  - `?aud=none` (or `?aud=` empty / `?aud=clear`) removes it.
 *  - Tag format: lowercase letters, digits, `-` and `_`, max 20 chars.
 *    Anything else is ignored (not stored, previous tag kept).
 *  - STRIPPED from the address bar after capture, so a URL copied out of a
 *    tagged browser doesn't tag whoever it's pasted to.
 *  - INSTALLS: iOS home-screen apps get their OWN storage, separate from
 *    Safari's, so localStorage alone loses the tag there. For a tagged
 *    browser the manifest link is swapped for a copy whose start_url carries
 *    `?aud=<tag>` (with `id` pinned to the original start_url so it's still
 *    the same app). Untagged visitors keep the static manifest untouched.
 *  - OUTBOUND LINKS to other Official Intelligence apps get `aud=<tag>`
 *    appended at click time, so the tag follows the person from app to app.
 *  - EVERY OTHER QUERY PARAMETER the page was opened with is carried too
 *    (added 2026-12-11, Ryan): `?track=false`, `?via=`, `?utm_*`, anything,
 *    into links to other OI apps AND this site's own pages, so it follows
 *    the person around as the site's links always seemed to. Captured at
 *    load, before any module strips its own keys, and kept for the tab's
 *    session (a reload whose URL was stripped keeps carrying it). A key the
 *    link already has wins. Never carried: credentials (token, code, ...).
 *
 * Plain script, no dependencies; load right after config.js. Exposes
 * `Audience.get()` → the tag string, or null for general traffic.
 */
const Audience = (() => {
    'use strict';

    const PARAM = 'aud';
    const CLEAR_VALUES = ['', 'none', 'clear', 'general'];
    const VALID = /^[a-z0-9_-]{1,20}$/;
    // Sibling apps whose links should carry the tag. Static asset hosts are
    // not apps and are left alone.
    const OI_ROOT = 'official-intelligence.art';
    const NON_APP_HOSTS = ['images.official-intelligence.art', 'music.official-intelligence.art'];

    const slug = (typeof PROJECT_SLUG === 'string' && PROJECT_SLUG) ? PROJECT_SLUG : 'oi';
    const KEY = slug + '_audience_v1';

    function normalize(v) {
        return String(v == null ? '' : v).trim().toLowerCase();
    }

    const tag = (function () {
        if (typeof location === 'undefined') return null;
        let fromUrl = null;
        try { fromUrl = new URLSearchParams(location.search || '').get(PARAM); } catch (e) {}
        let stored = null;
        try { stored = localStorage.getItem(KEY); } catch (e) {}
        if (stored && !VALID.test(stored)) stored = null;

        if (fromUrl === null) return stored;

        // Strip it now. Re-read the live URL so nothing else's params are
        // disturbed (other modules strip their own keys the same way).
        try {
            const p = new URLSearchParams(location.search || '');
            p.delete(PARAM);
            const q = p.toString();
            history.replaceState(history.state, '',
                location.pathname + (q ? '?' + q : '') + (location.hash || ''));
        } catch (e) { /* file:// / sandbox: capture still stands */ }

        const v = normalize(fromUrl);
        if (CLEAR_VALUES.indexOf(v) !== -1) {
            try { localStorage.removeItem(KEY); } catch (e) {}
            return null;
        }
        if (!VALID.test(v)) return stored;
        try { localStorage.setItem(KEY, v); } catch (e) {}
        return v;
    })();

    // ── Every other parameter (2026-12-11) ──
    const NEVER_FORWARD = /^(aud|token|access_token|refresh_token|id_token|code|state|password|secret|key|auth|session)$/i;
    const FWD_KEY = slug + '_forward_v1';
    const forward = (function () {
        if (typeof location === 'undefined') return [];
        let pairs = [];
        try {
            new URLSearchParams(location.search || '').forEach(function (v, k) {
                if (!NEVER_FORWARD.test(k)) pairs.push([k, v]);
            });
        } catch (e) {}
        try {
            if (pairs.length) sessionStorage.setItem(FWD_KEY, JSON.stringify(pairs));
            else {
                const saved = JSON.parse(sessionStorage.getItem(FWD_KEY) || '[]');
                if (Array.isArray(saved)) {
                    pairs = saved.filter(function (p) {
                        return Array.isArray(p) && p.length === 2 && !NEVER_FORWARD.test(String(p[0]));
                    }).map(function (p) { return [String(p[0]), String(p[1])]; });
                }
            }
        } catch (e) { /* storage blocked: this load's own parameters only */ }
        return pairs;
    })();

    // An OI page: another app, or this site itself (not the static hosts).
    function isOiPage(u) {
        if (!u || (u.protocol !== 'https:' && u.protocol !== 'http:')) return false;
        if (typeof location !== 'undefined' && u.origin === location.origin) return true;
        const h = u.hostname.toLowerCase();
        if (NON_APP_HOSTS.indexOf(h) !== -1) return false;
        return h === OI_ROOT || h.endsWith('.' + OI_ROOT);
    }

    function withParams(href) {
        if (!href || (!tag && !forward.length)) return href;
        let u;
        try { u = new URL(href, typeof location !== 'undefined' ? location.href : undefined); }
        catch (e) { return href; }
        let changed = false;
        if (forward.length && isOiPage(u)) {
            const had = {};
            u.searchParams.forEach(function (v, k) { had[k] = true; });
            forward.forEach(function (p) {
                if (had[p[0]]) return;
                u.searchParams.append(p[0], p[1]);
                changed = true;
            });
        }
        if (tag && isOiAppUrl(u) && !u.searchParams.has(PARAM)) {
            u.searchParams.set(PARAM, tag);
            changed = true;
        }
        return changed ? u.toString() : href;
    }

    function isOiAppUrl(u) {
        if (!u || (u.protocol !== 'https:' && u.protocol !== 'http:')) return false;
        const h = u.hostname.toLowerCase();
        if (NON_APP_HOSTS.indexOf(h) !== -1) return false;
        if (h !== OI_ROOT && !h.endsWith('.' + OI_ROOT)) return false;
        // Same origin keeps the tag through storage already.
        return typeof location === 'undefined' || u.origin !== location.origin;
    }

    function withTag(href) {
        if (!tag || !href) return href;
        let u;
        try { u = new URL(href, typeof location !== 'undefined' ? location.href : undefined); }
        catch (e) { return href; }
        if (!isOiAppUrl(u)) return href;
        if (u.searchParams.has(PARAM)) return href;   // an explicit tag wins
        u.searchParams.set(PARAM, tag);
        return u.toString();
    }

    // Rewrite at interaction time, so links rendered later (blog posts,
    // credits, menus built in JS) are covered without a DOM scan.
    function onLinkInteraction(e) {
        if (!tag && !forward.length) return;
        let el = e.target;
        while (el && el.nodeType === 1 && el.tagName !== 'A') el = el.parentNode;
        if (!el || el.tagName !== 'A') return;
        const raw = el.getAttribute('href');
        // In-page links ("#", "#section") and script buttons stay as written.
        if (!raw || raw.charAt(0) === '#') return;
        const next = withParams(el.href);
        if (next !== el.href) el.href = next;
    }
    if ((tag || forward.length) && typeof document !== 'undefined' && document.addEventListener) {
        ['mousedown', 'touchstart', 'keydown', 'click', 'auxclick', 'contextmenu'].forEach(function (t) {
            document.addEventListener(t, onLinkInteraction, { capture: true, passive: true });
        });
    }

    // Installed-app persistence: swap the manifest for one whose start_url
    // carries the tag. Only for tagged browsers.
    function swapManifest() {
        const link = document.querySelector('link[rel="manifest"]');
        if (!link || !link.href || !window.fetch) return;
        const base = link.href;
        fetch(base, { credentials: 'same-origin' }).then(function (r) {
            return r.ok ? r.json() : null;
        }).then(function (m) {
            if (!m || typeof m !== 'object') return;
            const abs = function (u) { try { return new URL(u, base).toString(); } catch (e) { return u; } };
            const start = new URL(m.start_url || './', base);
            // Pin the app identity to the ORIGINAL start_url, so a tagged
            // install is the same app as an untagged one (Chrome derives
            // the id from start_url when `id` is absent).
            if (!m.id) m.id = start.pathname;
            else m.id = abs(m.id);
            start.searchParams.set(PARAM, tag);
            m.start_url = start.toString();
            m.scope = abs(m.scope || './');
            ['icons', 'screenshots', 'shortcuts'].forEach(function (k) {
                if (!Array.isArray(m[k])) return;
                m[k].forEach(function (it) {
                    if (it && it.src) it.src = abs(it.src);
                    if (it && it.url) it.url = abs(it.url);
                    if (it && Array.isArray(it.icons)) it.icons.forEach(function (ic) { if (ic && ic.src) ic.src = abs(ic.src); });
                });
            });
            link.href = 'data:application/manifest+json;charset=utf-8,'
                + encodeURIComponent(JSON.stringify(m));
        }).catch(function () { /* static manifest stays */ });
    }
    if (tag && typeof document !== 'undefined') {
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', swapManifest);
        else swapManifest();
    }

    return {
        get: function () { return tag; },
        withTag: withTag,
        withParams: withParams,
    };
})();
