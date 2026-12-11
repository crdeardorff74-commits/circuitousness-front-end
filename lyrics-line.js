/**
 * LyricsLine — the line being sung in the current song, one line at a time,
 * in a game's now-playing box (added 2026-12-10).
 *
 * A slimmed-down copy of Digeratist's lyrics engine (digeratist-front-end/
 * lyrics.js): same data, same timing rules, but only the current line is
 * shown, never the whole text. Its words light up as they're sung when the
 * line has word times.
 *
 * SHARED VERBATIM between the game front-ends (tantro, circuitousness), like
 * audience.js: change one, copy it to the others.
 *
 * Data: the songs API marks each song `lyrics` (2 = timed, 1 = words only,
 * 0/absent = none). Only timed songs are fetched, from
 * AUTH_API/api/digeratist/lyrics/<key> as [{ x, t, w? }, { x: '' }, ...]
 * (see official-intelligence-api/lyrics.py).
 *
 * Use:  LyricsLine.attach(el, { source, onShowChange, storageKey })
 *   el            the element the line is written into
 *   source()      → { key, lyrics, time } for the song playing now and its
 *                   position in seconds, or null when nothing is shown
 *   onShowChange(on)  optional: true once the song's first line is sung
 *                   (until then, and for songs without timed lyrics, false),
 *                   so the game can keep the row collapsed till it's needed
 *   onEnabledChange(on)  optional: the setting was switched (the element
 *                   itself is hidden while it's off)
 *   storageKey    localStorage key of the on/off setting (on by default);
 *                   passed in because TANTЯO has no PROJECT_SLUG.
 * The setting is kept here: isEnabled / setEnabled. A game that wires its
 * toggle before the box exists calls setStorageKey(key) first.
 */
const LyricsLine = (() => {
    // Timing rules, as in Digeratist's lyrics.js (see the reasons there).
    const LEAD_S = 0.15;          // a line lights this early: the eye is slower than the ear
    const WORD_LEAD_S = 0.05;
    const WORD_GAP_MAX_S = 4;     // a word this far after the one before was misheard by the aligner
    const WORD_STEP_S = 0.4;
    const MIN_WORD_S = 0.1;       // words closer than this are spread out (see wordTimes)
    const CRAM_S = 0.5;           // a line this close before the next was never sung there
    // Only one line shows, so it has to go away in instrumental breaks: this
    // long after its last word (or its start, when it has no word times).
    const HOLD_AFTER_WORD_S = 2.5;
    const HOLD_AFTER_LINE_S = 6;
    // The lit (blue) word fades to sung white this long after it starts,
    // rather than staying lit until the next word (Digeratist's WORD_HOLD_S).
    const WORD_LIT_S = 1;
    const TICK_MS = 100;

    let storageKey = null;
    let enabled = true;

    const cache = new Map();      // key → Promise<lines | null>

    // Suno's lyric text breaks lines where commas were, and keeps its stage
    // directions in brackets beside the sung words (Ryan, 2026-12-11). So a
    // quote loses its tag ('"Say it again' / '" he growls'), a direction can
    // run over two lines ('[spoken' / 'Half-laughing]'), and 78 lines read
    // like '[low vocal register] Careful what you call him'. Shown tidied,
    // stored data untouched: bracketed words are dropped with their word
    // times (a bracket left open carries on into the next line), a line left
    // with nothing is dropped, and a line that starts with a closing quote
    // is joined to the line before it.
    const CLOSE_QUOTE = /^["”’]+(?=\s|$)/;
    function tidy(lines) {
        const out = [];
        let inBracket = false;
        for (const l of lines) {
            if (!l || !l.x) {
                inBracket = false;
                if (out.length && out[out.length - 1].x) out.push({ x: '' });
                continue;
            }
            const ws = l.x.split(/\s+/).filter(Boolean);
            const hasW = l.t != null && Array.isArray(l.w) && l.w.length === ws.length;
            const xs = [], w = [];
            ws.forEach((word, i) => {
                let kept = '';
                for (const ch of word) {
                    if (ch === '[') inBracket = true;
                    else if (ch === ']') inBracket = false;
                    else if (!inBracket) kept += ch;
                }
                if (kept) { xs.push(kept); if (hasW) w.push(l.w[i]); }
            });
            if (!xs.length) continue;
            // A first word the aligner heard far too early: the line lit
            // seconds before it was sung ("George" 7.6 s before "Harrison sat
            // and wrote...", Ryan 2026-12-11; 19 lines). With two or more words
            // after it to go by, it moves up to just before the second word,
            // and the line's time with it. (A late word is handled in wordTimes.)
            if (hasW && w.length >= 3 && w[1] - w[0] > WORD_GAP_MAX_S) {
                w[0] = w[1] - Math.min(Math.max(w[2] - w[1], MIN_WORD_S), WORD_STEP_S);
            }
            const n = { x: xs.join(' ') };
            if (l.t != null) {
                n.t = hasW ? w[0] : l.t;
                if (hasW) n.w = w;
            }
            const prev = out[out.length - 1];
            const q = n.x.match(CLOSE_QUOTE);
            if (q && prev && prev.x) {
                const rest = n.x.slice(q[0].length).trim();
                prev.x += q[0] + (rest ? ' ' + rest : '');
                if (rest) {
                    if (prev.w && n.w) prev.w = prev.w.concat(n.w.slice(1));
                    else delete prev.w;
                }
                if (prev.t == null && n.t != null) prev.t = n.t;
                continue;
            }
            out.push(n);
        }
        while (out.length && !out[out.length - 1].x) out.pop();
        return out;
    }

    // A redacted word (Ryan, 2026-12-11): N3UR0LƎSE's text is binary, but
    // "Kalamazoo" is plainly sung, so the bots' plot shows through only while
    // they say it. Written in the line as {cover|reveal} inside one word
    // ("{0011111001011001|Kalamazoo},"; no spaces in either half, so word
    // times still count one word): the cover shows, and the reveal from the
    // moment that word is sung until the line goes. Without word times it
    // stays covered.
    const REDACTED = /\{([^{}|]*)\|([^{}]*)\}/g;
    function face(word, reveal) { return word.replace(REDACTED, reveal ? '$2' : '$1'); }

    function fetchLines(key) {
        if (!cache.has(key)) {
            const p = fetch(`${AppConfig.AUTH_API}/api/digeratist/lyrics/${encodeURIComponent(key)}`)
                .then((r) => (r.ok ? r.json() : null))
                .then((d) => (d && Array.isArray(d.lines) ? d.lines : null))
                .catch(() => { cache.delete(key); return null; });   // offline: try again next time
            cache.set(key, p);
        }
        return cache.get(key);
    }

    function crammed(lines) {
        const out = new Set();
        let prev = -1;
        for (let i = 0; i < lines.length; i++) {
            const l = lines[i];
            if (!l.x || l.t == null) continue;
            if (prev >= 0 && l.t - lines[prev].t < CRAM_S) out.add(prev);
            prev = i;
        }
        return out;
    }

    /** The timed lines worth showing, in order, each with its word times cleaned up. */
    function prepare(lines) {
        lines = tidy(lines);
        const cram = crammed(lines);
        const out = [];
        for (let i = 0; i < lines.length; i++) {
            const l = lines[i];
            if (!l.x || l.t == null || cram.has(i)) continue;
            const words = l.x.split(/\s+/).filter(Boolean);
            out.push({ x: l.x, t: l.t, words, w: wordTimes(l, words) });
        }
        return out;
    }

    function wordTimes(line, words) {
        if (!Array.isArray(line.w) || line.w.length !== words.length) return null;
        const w = line.w.slice();
        const gaps = [];
        for (let i = 1; i < w.length; i++) {
            const g = w[i] - w[i - 1];
            if (g > 0 && g <= WORD_GAP_MAX_S) gaps.push(g);
        }
        gaps.sort((a, b) => a - b);
        const step = gaps.length ? gaps[gaps.length >> 1] : WORD_STEP_S;
        for (let i = 1; i < w.length; i++) {
            if (w[i] - w[i - 1] > WORD_GAP_MAX_S) w[i] = w[i - 1] + step;
        }
        // Words the aligner started at (almost) the same moment never lit: the
        // highlight went straight past them ("Her" in "(In Her hands)", Ryan
        // 2026-12-11; 1829 words, 3 % of the catalogue). A run of words each
        // starting less than MIN_WORD_S after the one before shares out the
        // time up to the next word evenly; a run that ends the line takes the
        // line's usual spacing (kept between 0.2 and WORD_STEP_S).
        for (let i = 1; i < w.length; i++) {
            if (w[i] - w[i - 1] >= MIN_WORD_S) continue;
            const a = i - 1;
            let b = i;
            while (b + 1 < w.length && w[b + 1] - w[b] < MIN_WORD_S) b++;
            const n = b - a + 1;
            const end = b + 1 < w.length ? w[b + 1] : w[a] + n * Math.min(Math.max(step, 0.2), WORD_STEP_S);
            for (let k = 1; k < n; k++) w[a + k] = w[a] + k * (end - w[a]) / n;
            i = b;
        }
        return w;
    }

    /** Index of the line on show at t seconds, or -1 (before the first, or in a break). */
    function lineAt(lines, t) {
        let idx = -1;
        for (let i = 0; i < lines.length; i++) {
            if (lines[i].t - LEAD_S <= t) idx = i; else break;
        }
        if (idx < 0) return -1;
        const l = lines[idx];
        const end = l.w ? l.w[l.w.length - 1] + HOLD_AFTER_WORD_S : l.t + HOLD_AFTER_LINE_S;
        return t <= end ? idx : -1;
    }

    function wordAt(line, t) {
        let idx = -1;
        if (!line.w) return idx;
        for (let i = 0; i < line.w.length; i++) {
            if (line.w[i] - WORD_LEAD_S <= t) idx = i; else break;
        }
        return idx;
    }

    // --- Display -------------------------------------------------------
    let el = null, getSource = null, onShowChange = null, onEnabledChange = null, timer = null;
    let songKey = null;      // the song the lines belong to
    let lines = null;        // its prepared lines, once fetched
    let shown = false;       // the song's first line has been sung (onShowChange state)
    let lineIdx = -2;        // the line rendered now (-1 = none)
    let wordState = -2;      // current word index * 2, + 1 once its lit time is over
    let spans = [];

    function setShown(on) {
        if (on === shown) return;
        shown = on;
        if (onShowChange) { try { onShowChange(on); } catch (e) {} }
    }

    function render(idx, line) {
        lineIdx = idx; wordState = -2;
        el.textContent = '';
        spans = [];
        if (!line) { el.classList.remove('ll-on'); return; }
        if (line.w) {
            line.words.forEach((word, i) => {
                if (i) el.appendChild(document.createTextNode(' '));
                const s = document.createElement('span');
                s.textContent = face(word, false);
                el.appendChild(s);
                spans.push(s);
            });
        } else {
            el.textContent = face(line.x, false);
        }
        // Restart the fade-in for each new line.
        el.classList.remove('ll-on');
        void el.offsetWidth;
        el.classList.add('ll-on');
    }

    function tick() {
        const src = enabled ? getSource() : null;
        const key = src && src.lyrics === 2 ? src.key : null;
        if (key !== songKey) {
            songKey = key; lines = null;
            render(-1, null);
            setShown(false);
            if (key) {
                fetchLines(key).then((ls) => {
                    if (songKey !== key || !ls) return;
                    lines = prepare(ls);
                });
            }
        }
        if (!lines || !lines.length || !src) { setShown(false); return; }
        const t = src.time || 0;
        // Collapsed until the first line lights (a skip back before it collapses again).
        setShown(t >= lines[0].t - LEAD_S);
        const idx = lineAt(lines, t);
        if (idx !== lineIdx) render(idx, idx >= 0 ? lines[idx] : null);
        if (idx < 0 || !spans.length) return;
        const line = lines[idx];
        const wi = wordAt(line, t);
        const faded = wi >= 0 && t - line.w[wi] >= WORD_LIT_S;
        const state = wi * 2 + (faded ? 1 : 0);
        if (state === wordState) return;
        wordState = state;
        spans.forEach((s, i) => {
            s.classList.toggle('ll-sung', i < wi || (i === wi && faded));
            s.classList.toggle('ll-now', i === wi && !faded);
            const word = line.words[i];
            if (word.indexOf('{') >= 0) s.textContent = face(word, i <= wi);
        });
    }

    function attach(target, opts) {
        opts = opts || {};
        el = target; getSource = opts.source; onShowChange = opts.onShowChange || null;
        onEnabledChange = opts.onEnabledChange || null;
        if (opts.storageKey) setStorageKey(opts.storageKey);
        if (!el || typeof getSource !== 'function') return;
        el.classList.add('lyrics-line');
        el.setAttribute('aria-hidden', 'true');   // the music isn't read out either
        el.hidden = !enabled;
        if (!timer) timer = setInterval(tick, TICK_MS);
    }

    function setStorageKey(key) {
        if (!key || key === storageKey) return;
        storageKey = key;
        try { enabled = localStorage.getItem(storageKey) !== 'false'; } catch (e) {}
    }

    function isEnabled() { return enabled; }
    function setEnabled(v) {
        enabled = !!v;
        if (storageKey) {
            try { localStorage.setItem(storageKey, enabled ? 'true' : 'false'); } catch (e) {}
        }
        if (el) el.hidden = !enabled;
        if (el && getSource) tick();
        if (onEnabledChange) { try { onEnabledChange(enabled); } catch (e) {} }
    }

    return { attach, setStorageKey, isEnabled, setEnabled, lineAt, wordAt, prepare, tidy, face };
})();
