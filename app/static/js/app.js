/* ==============================
   FlavorMatch — app JS
   ============================== */

const LOCATION_LABEL = 'Nairobi';
const HOME_POINT = { latitude: -1.2921, longitude: 36.8219 };
const MOVE_THRESHOLD_KM = 0.05;
const THEME_KEY = 'flavormatch.theme';
const TOKEN_KEY = 'flavormatch.token';
const PLACEHOLDER_TOTAL = 'KES 1,500';
const MATCH_MAX = 7;
const MATCH_BATCH = 3;
const BROWSE_PAGE_SIZE = 12;

const state = {
    currentUserId: null,
    currentUser: null,
    deviceLocation: null,
    geoWatchId: null,
    geoNoticeShown: false,
    matchReload: false,
    prefs: { preferred_cuisines: [], preferred_price_tiers: [], dietary_restrictions: [] },

    matches: [],
    matchOffset: 0,
    matchHasMore: true,
    isLoadingMatches: false,
    query: '',
    searchResults: [],
    searchLoading: false,
    searchError: false,
    searchSeq: 0,
    radiusKm: 25,

    restaurants: [],
    browseOffset: 0,
    browseTotal: 0,
    browseHasMore: true,
    isLoadingBrowse: false,
    browseLoaded: false,

    mapMode: 'recs',
    activeTab: 'matches',
    authMode: 'login',
    resetToken: '',
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

/* ---------- API ---------- */
function sessionToken() {
    return localStorage.getItem(TOKEN_KEY) || '';
}

/* ---------- Landing and auth ---------- */
const AUTH_COPY = {
    login: { title: 'Log in', sub: '' },
    signup: { title: 'Create an account', sub: 'Tell us who you are and start finding meals.' },
    forgot: { title: 'Reset your password', sub: 'Enter your email and we will send you a link.' },
    reset: { title: 'Choose a new password', sub: 'Type a new password for your account.' },
};

function showAuthError(message, kind = 'error') {
    const box = $('#auth-error');
    box.textContent = message;
    box.classList.toggle('show', Boolean(message));
    box.classList.toggle('success', kind === 'success');
}

function setAuthMode(mode) {
    state.authMode = mode;
    $('#login-form').hidden = mode !== 'login';
    $('#signup-form').hidden = mode !== 'signup';
    $('#forgot-form').hidden = mode !== 'forgot';
    $('#reset-form').hidden = mode !== 'reset';
    $('#auth-title').textContent = AUTH_COPY[mode].title;
    $('#auth-sub').textContent = AUTH_COPY[mode].sub;
    $('#auth-sub').hidden = !AUTH_COPY[mode].sub;
    const alt = mode === 'login' || mode === 'signup';
    $('#auth-alt').hidden = !alt;
    $('#auth-alt-text').textContent = mode === 'login' ? "Don't have an account?" : 'Already have an account?';
    $('#auth-alt-btn').textContent = mode === 'login' ? 'Create account' : 'Log in';
    $('#auth-hint').hidden = mode !== 'login' || !$('#auth-hint').innerHTML;
}

async function loadDemoHint() {
    try {
        const resp = await fetch('/auth/demo');
        const data = await resp.json();
        if (!data.enabled) return;
        const hint = $('#auth-hint');
        hint.innerHTML = `Demo accounts use the password <code>${escapeHtml(data.password)}</code>.`
            + ` For example, <code>${escapeHtml(data.email)}</code>.`;
        hint.hidden = state.authMode !== 'login';
    } catch (e) {
        /* no hint without a server answer */
    }
}

function showScreen(screen) {
    document.body.classList.toggle('gate', screen !== 'app');
    $('#landing-screen').hidden = screen !== 'landing';
    $('#auth-screen').hidden = screen !== 'auth';
    updateThemeColor();
}

function showLanding() {
    showScreen('landing');
}

function showAuth(mode = 'login', message = '', kind = 'error') {
    showScreen('auth');
    showAuthError(message, kind);
    setAuthMode(mode);
}

function setPasswordToggle(wrap) {
    const toggle = wrap.querySelector('.password-toggle');
    const show = wrap.querySelector('input').type === 'text';
    toggle.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    toggle.setAttribute('aria-pressed', String(show));
    if (toggle.classList.contains('icon-toggle')) {
        toggle.querySelector('.lock-closed').hidden = show;
        toggle.querySelector('.lock-open').hidden = !show;
    } else {
        toggle.textContent = show ? 'Hide' : 'Show';
    }
}

function resetPasswordToggles() {
    $$('.password-input').forEach((wrap) => {
        wrap.querySelector('input').type = 'password';
        setPasswordToggle(wrap);
    });
}

function initPasswordToggles() {
    $$('.password-input').forEach((wrap) => {
        const input = wrap.querySelector('input');
        wrap.querySelector('.password-toggle').addEventListener('click', () => {
            input.type = input.type === 'password' ? 'text' : 'password';
            setPasswordToggle(wrap);
        });
    });
}

function endSession(reason = '') {
    localStorage.removeItem(TOKEN_KEY);
    stopLocating();
    state.currentUserId = null;
    state.currentUser = null;
    state.deviceLocation = null;
    state.geoNoticeShown = false;
    state.matchReload = false;
    updateLocationLabel();
    $$('.modal-overlay.active').forEach((el) => el.classList.remove('active'));
    if (reason) showAuth('login', reason);
    else showLanding();
}

function enterApp(session) {
    localStorage.setItem(TOKEN_KEY, session.token);
    showScreen('app');
    showAuthError('');
    resetPasswordToggles();
    $('#login-form').reset();
    $('#signup-form').reset();
    switchTab('matches');
    setCurrentUser(session.user);
}

async function postJson(url, payload) {
    const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    });
    if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err.detail || `HTTP ${resp.status}`);
    }
    return resp.json();
}

async function submitLogin(event) {
    event.preventDefault();
    showAuthError('');
    const email = $('#login-email').value.trim();
    const password = $('#login-password').value;
    if (!email || !password) {
        showAuthError('Enter your email and password.');
        return;
    }
    const button = $('#login-submit');
    button.disabled = true;
    button.textContent = 'Logging in…';
    try {
        enterApp(await postJson('/auth/login', { email, password }));
    } catch (e) {
        showAuthError(plainError(e, "Couldn't log you in. Check your connection, then try again."));
    }
    button.disabled = false;
    button.textContent = 'Log in';
}

async function createAccount({ name, email, password, latitude = null, longitude = null }) {
    if (!name || !email || !password) {
        throw new Error('Name, email and password are required.');
    }
    if (password.length < 8) {
        throw new Error('Use at least 8 characters for the password.');
    }
    const user = await postJson('/users', { name, email, password, latitude, longitude });
    return postJson('/auth/login', { email: user.email, password });
}

async function submitSignup(event) {
    event.preventDefault();
    showAuthError('');
    const button = $('#signup-submit');
    button.disabled = true;
    button.textContent = 'Creating…';
    try {
        const session = await createAccount({
            name: $('#signup-name').value.trim(),
            email: $('#signup-email').value.trim(),
            password: $('#signup-password').value,
        });
        enterApp(session);
        toast(`Welcome, ${session.user.name}`);
    } catch (e) {
        showAuthError(plainError(e, "Couldn't create your account. Check your connection, then try again."));
    }
    button.disabled = false;
    button.textContent = 'Create account';
}

async function submitForgot(event) {
    event.preventDefault();
    showAuthError('');
    const email = $('#forgot-email').value.trim();
    if (!email) {
        showAuthError('Enter your email.');
        return;
    }
    const button = $('#forgot-submit');
    button.disabled = true;
    button.textContent = 'Sending…';
    try {
        const data = await postJson('/auth/forgot-password', { email });
        $('#forgot-form').reset();
        showAuth('login', data.message, 'success');
    } catch (e) {
        showAuthError(plainError(e, "Couldn't send the reset link. Check your connection, then try again."));
    }
    button.disabled = false;
    button.textContent = 'Send reset link';
}

async function submitReset(event) {
    event.preventDefault();
    showAuthError('');
    const password = $('#reset-password').value;
    if (password.length < 8) {
        showAuthError('Use at least 8 characters for the password.');
        return;
    }
    const button = $('#reset-submit');
    button.disabled = true;
    button.textContent = 'Saving…';
    try {
        const data = await postJson('/auth/reset-password', { token: state.resetToken, password });
        state.resetToken = '';
        $('#reset-form').reset();
        resetPasswordToggles();
        history.replaceState(null, '', location.pathname);
        showAuth('login', data.message, 'success');
    } catch (e) {
        showAuthError(plainError(e, "Couldn't change your password. Check your connection, then try again."));
    }
    button.disabled = false;
    button.textContent = 'Change password';
}

async function api(url, options = {}) {
    const token = sessionToken();
    const resp = await fetch(url, {
        headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...options.headers,
        },
        ...options,
    });
    if (resp.status === 401) {
        const ended = new Error('Your session has ended; log in again');
        ended.sessionEnded = true;
        endSession('Your session has ended. Log in again.');
        throw ended;
    }
    if (!resp.ok) {
        const err = await resp.json().catch(() => ({ detail: resp.statusText }));
        throw new Error(err.detail || `HTTP ${resp.status}`);
    }
    return resp.json();
}

/* ---------- Helpers ---------- */
function toast(msg, type = 'success') {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = msg;
    $('#toast-container').appendChild(el);
    setTimeout(() => el.remove(), 3200);
}

function plainError(e, fallback) {
    const msg = e && e.message ? e.message : '';
    if (!msg || /failed to fetch|networkerror|load failed|HTTP \d+/i.test(msg)) return fallback;
    return msg;
}

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[ch]));
}

function distanceKm(a, b) {
    const R = 6371;
    const toRad = (deg) => (deg * Math.PI) / 180;
    const dLat = toRad(b.latitude - a.latitude);
    const dLon = toRad(b.longitude - a.longitude);
    const lat1 = toRad(a.latitude);
    const lat2 = toRad(b.latitude);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(h));
}

function userPoint() {
    if (state.deviceLocation) return state.deviceLocation;
    const u = state.currentUser;
    if (u && u.latitude != null && u.longitude != null) {
        return { latitude: u.latitude, longitude: u.longitude };
    }
    return HOME_POINT;
}

let locationLabelSeq = 0;

function locationSource() {
    if (state.deviceLocation) {
        return { point: state.deviceLocation, fallback: 'Current location', lookup: true };
    }
    const u = state.currentUser;
    if (u && u.latitude != null && u.longitude != null) {
        return {
            point: { latitude: u.latitude, longitude: u.longitude },
            fallback: 'Saved location',
            lookup: true,
        };
    }
    return { point: HOME_POINT, fallback: LOCATION_LABEL, lookup: false };
}

function updateLocationLabel() {
    const seq = ++locationLabelSeq;
    const source = locationSource();
    const label = $('#location-label');
    label.textContent = source.fallback;
    if (!source.lookup || !state.currentUserId) return;
    api(`/geocode?lat=${source.point.latitude}&lon=${source.point.longitude}`)
        .then((data) => {
            if (seq !== locationLabelSeq || !data.place) return;
            label.textContent = data.place;
        })
        .catch(() => {
            /* keep the fallback label when the place is unknown */
        });
}

function stopLocating() {
    if (state.geoWatchId != null) {
        navigator.geolocation.clearWatch(state.geoWatchId);
        state.geoWatchId = null;
    }
}

function locateUser(userId) {
    stopLocating();
    if (!navigator.geolocation) return;
    state.geoWatchId = navigator.geolocation.watchPosition(
        (position) => {
            if (state.currentUserId !== userId) return;
            const point = {
                latitude: position.coords.latitude,
                longitude: position.coords.longitude,
            };
            const moved = !state.deviceLocation
                || distanceKm(state.deviceLocation, point) > MOVE_THRESHOLD_KM;
            if (!moved) return;
            state.deviceLocation = point;
            updateLocationLabel();
            loadMatches({ reset: true });
            if (state.activeTab === 'map') updateMap();
        },
        () => {
            if (state.currentUserId !== userId || state.geoNoticeShown) return;
            state.geoNoticeShown = true;
            const u = state.currentUser;
            const hasSaved = u && u.latitude != null && u.longitude != null;
            toast(hasSaved
                ? 'Live location is off. Using your saved location.'
                : 'Live location is off. Using Nairobi.', 'error');
        },
        { enableHighAccuracy: true, timeout: 15000, maximumAge: 10000 },
    );
}

function strengthFor(score) {
    if (score >= 0.5) return 'strong';
    if (score >= 0.25) return 'fair';
    return 'weak';
}

const STRENGTH_LABEL = { strong: 'Strong match', fair: 'Fair match', weak: 'Weak match' };
const STRENGTH_SHORT = { strong: 'Strong', fair: 'Fair', weak: 'Weak' };
const SPARKLE = '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"></path></svg>';
const CHEVRON = '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"></path></svg>';

function formatDistance(r) {
    if (r.latitude == null || r.longitude == null) return '';
    return `${distanceKm(userPoint(), r).toFixed(1)} km`;
}

function matchMeta(r) {
    return [r.cuisine_type, r.price_tier, formatDistance(r)].filter(Boolean).join(' · ');
}

/* ---------- Theme ---------- */
function currentTheme() {
    return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

function updateThemeColor() {
    const meta = $('#theme-color-meta');
    if (!meta) return;
    const onLanding = !$('#landing-screen').hidden;
    const color = onLanding ? '#1b110a' : (currentTheme() === 'dark' ? '#14110e' : '#f6f1e8');
    meta.setAttribute('content', color);
}

function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    const toggle = $('#dark-mode-switch');
    if (toggle) toggle.setAttribute('aria-checked', theme === 'dark' ? 'true' : 'false');
    updateThemeColor();
}

function savedTheme() {
    try {
        return localStorage.getItem(THEME_KEY);
    } catch (e) {
        return null;
    }
}

function initTheme() {
    applyTheme(currentTheme());
    $('#dark-mode-switch').addEventListener('click', () => {
        const next = currentTheme() === 'dark' ? 'light' : 'dark';
        localStorage.setItem(THEME_KEY, next);
        applyTheme(next);
    });
    const systemDark = window.matchMedia('(prefers-color-scheme: dark)');
    systemDark.addEventListener('change', (event) => {
        if (savedTheme()) return;
        applyTheme(event.matches ? 'dark' : 'light');
    });
}

/* ---------- Navigation ---------- */
const SECTION_BY_TAB = {
    matches: 'matches-section',
    browse: 'browse-section',
    map: 'map-section',
    profile: 'profile-section',
    preferences: 'prefs-section',
    about: 'about-section',
    order: 'order-section',
};

function switchTab(tab) {
    state.activeTab = tab;
    $$('.section').forEach((section) => section.classList.remove('active'));

    const section = document.getElementById(SECTION_BY_TAB[tab]);
    if (section) section.classList.add('active');

    $$('.tab').forEach((item) => {
        const isActive = item.dataset.tab === tab;
        item.classList.toggle('on', isActive);
        if (isActive) item.setAttribute('aria-current', 'page');
        else item.removeAttribute('aria-current');
    });

    const fullScreen = ['order', 'preferences', 'about'];
    document.body.classList.toggle('tabbar-hidden', fullScreen.includes(tab));
    const scroller = section?.querySelector('.scroll');
    if (scroller) scroller.scrollTop = 0;
    window.scrollTo(0, 0);

    if (tab === 'browse' && !state.browseLoaded) loadRestaurants({ reset: true });

    if (tab === 'map') {
        if (!mapState.map) initMap();
        if (mapState.map) {
            mapState.map.invalidateSize();
            updateMap();
        }
    }
}

/* ---------- Session ---------- */
async function loadSession() {
    try {
        setCurrentUser(await api('/auth/me'));
    } catch (e) {
        if (!e.sessionEnded) toast("Couldn't load your account. Check your connection, then try again.", 'error');
    }
}

function setCurrentUser(user) {
    state.currentUserId = user.id;
    state.currentUser = user;
    state.deviceLocation = null;
    state.geoNoticeShown = false;
    state.matchReload = false;
    updateLocationLabel();

    renderProfile();

    resetBrowse();
    loadPreferences();
    loadMatches({ reset: true });
    locateUser(user.id);
}

function resetBrowse() {
    state.restaurants = [];
    state.browseOffset = 0;
    state.browseHasMore = true;
    state.browseTotal = 0;
    state.browseLoaded = false;
}

/* ---------- Preferences (saved values) ---------- */
async function loadPreferences() {
    if (!state.currentUserId) return;
    try {
        state.prefs = await api(`/users/${state.currentUserId}/preferences`);
    } catch (e) {
        toast("Couldn't load your preferences. Check your connection, then try again.", 'error');
    }
}

/* ---------- Matches ---------- */
function visibleMatches() {
    const point = userPoint();
    const search = state.query.trim().toLowerCase();
    return state.matches.filter((r) => {
        if (state.radiusKm && r.latitude != null && r.longitude != null) {
            if (distanceKm(point, r) > state.radiusKm) return false;
        }
        if (!search) return true;
        return `${r.name} ${r.cuisine_type}`.toLowerCase().includes(search);
    });
}

const SKELETON_MATCH_ROW = `
    <div class="skeleton-row" aria-hidden="true">
        <div class="sk sk--thumb"></div>
        <div class="grow skeleton-lines">
            <div class="sk sk--name"></div>
            <div class="sk sk--sub"></div>
        </div>
        <div class="sk sk--badge"></div>
    </div>`;

const SKELETON_BROWSE_ROW = `
    <div class="skeleton-row" aria-hidden="true">
        <div class="sk sk--thumb"></div>
        <div class="grow skeleton-lines">
            <div class="sk sk--name"></div>
            <div class="sk sk--sub"></div>
        </div>
        <div class="sk sk--chev"></div>
    </div>`;

function matchesSkeletonMarkup(count) {
    const rows = Math.max(count - 1, 0);
    return `
        <article class="match-card skeleton-card" aria-hidden="true">
            <div class="sk sk--photo"></div>
            <div class="skeleton-body">
                <div class="sk sk--title"></div>
                <div class="sk sk--meta"></div>
                <div class="sk sk--reason"></div>
            </div>
        </article>
        ${rows ? `<div class="grp" aria-hidden="true">${SKELETON_MATCH_ROW.repeat(rows)}</div>` : ''}`;
}

function browseSkeletonMarkup(count) {
    return `<div class="grp" aria-hidden="true">${SKELETON_BROWSE_ROW.repeat(count)}</div>`;
}

function modalSkeletonMarkup() {
    return `
        <div class="skeleton-lines" aria-hidden="true">
            <div class="sk sk--line"></div>
            <div class="sk sk--line sk--w70"></div>
            <div class="sk sk--block"></div>
            <div class="sk sk--btn"></div>
        </div>`;
}

function openOnKey(el, fn) {
    el.addEventListener('click', fn);
    el.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            fn();
        }
    });
}

function matchCard(r) {
    const strength = strengthFor(r.score ?? 0);
    return `
        <article class="match-card" data-id="${r.id}" tabindex="0" role="button"
                 aria-label="${escapeHtml(r.name)}, ${STRENGTH_LABEL[strength]}">
            <div class="match-photo" aria-hidden="true"><span class="badge">${STRENGTH_LABEL[strength]}</span></div>
            <div class="match-body">
                <p class="title-2">${escapeHtml(r.name)}</p>
                <p class="foot">${escapeHtml(matchMeta(r))}</p>
                <p class="foot match-reason">${SPARKLE}${escapeHtml(matchReason(r))}</p>
            </div>
        </article>`;
}

function matchRow(r) {
    const strength = strengthFor(r.score ?? 0);
    return `
        <article class="rw th rw--tap match-row" data-id="${r.id}" tabindex="0" role="button"
                 aria-label="${escapeHtml(r.name)}, ${STRENGTH_LABEL[strength]}">
            <div class="thumb" aria-hidden="true"></div>
            <div class="grow">
                <p class="title-3">${escapeHtml(r.name)}</p>
                <p class="foot">${escapeHtml(matchMeta(r))}</p>
            </div>
            <span class="badge badge--${strength}">${STRENGTH_SHORT[strength]}</span>
        </article>`;
}

function matchReason(r) {
    if ((state.prefs.preferred_cuisines || []).includes(r.cuisine_type)) {
        return `Because you like ${r.cuisine_type}`;
    }
    const rating = r.average_rating ? `★ ${r.average_rating.toFixed(1)}` : 'New';
    return `${rating} · ${Math.round((r.score ?? 0) * 100)}% match`;
}

function renderSearchMatches(container, query) {
    if (state.searchLoading) {
        container.setAttribute('aria-busy', 'true');
        container.innerHTML = matchesSkeletonMarkup(3);
        return;
    }
    if (state.searchError) {
        container.innerHTML = `<div class="empty-state">
            <div class="empty-icon" aria-hidden="true">🍽️</div>
            <h3>Couldn't search restaurants</h3>
            <p>Check your connection, then try again.</p>
        </div>`;
        return;
    }
    const results = state.searchResults;
    if (!results.length) {
        container.innerHTML = `<div class="empty-state">
            <div class="empty-icon" aria-hidden="true">🍽️</div>
            <h3>No matches for "${escapeHtml(query)}"</h3>
            <p>No restaurant name or cuisine matches that search. Try another name or cuisine.</p>
        </div>`;
        return;
    }
    container.innerHTML = `
        <div class="row">
            <h2 class="title-2">Search results</h2>
            <span class="foot">${results.length} ${results.length === 1 ? 'restaurant' : 'restaurants'}</span>
        </div>`;
    const grid = document.createElement('div');
    grid.className = 'grp';
    results.forEach((r) => grid.appendChild(createBrowseCard(r)));
    container.appendChild(grid);
}

function renderMatches() {
    const container = $('#recs-content');
    const button = $('#find-match-btn');
    container.removeAttribute('aria-busy');
    const query = state.query.trim();

    if (query) {
        button.hidden = true;
        renderSearchMatches(container, query);
        return;
    }
    button.hidden = false;

    if (!state.matches.length) {
        container.innerHTML = state.deviceLocation
            ? `<div class="empty-state">
                <div class="empty-icon" aria-hidden="true">🍽️</div>
                <h3>No restaurants near you</h3>
                <p>We found no restaurants close to your location.</p>
            </div>`
            : `<div class="empty-state">
                <div class="empty-icon" aria-hidden="true">🍽️</div>
                <h3>No matches yet</h3>
                <p>Set your taste preferences in You to get picks.</p>
            </div>`;
    } else {
        const list = visibleMatches();
        if (list.length) {
            const top = list[0];
            const rest = list.slice(1);
            container.innerHTML = `
                ${matchCard(top)}
                <div class="row">
                    <h2 class="title-2">More picks</h2>
                    <span class="foot" id="matches-count"></span>
                </div>
                <div class="grp">${rest.map(matchRow).join('')}</div>`;
        } else {
            container.innerHTML = `<div class="empty-state">
                <div class="empty-icon" aria-hidden="true">🍽️</div>
                <h3>No restaurants in range</h3>
                <p>No picks are within ${state.radiusKm} km of your location.</p>
            </div>`;
        }

        container.querySelectorAll('[data-id]').forEach((card) => {
            openOnKey(card, () => showRestaurantDetail(Number(card.dataset.id)));
        });
    }

    button.disabled = state.isLoadingMatches || !state.matchHasMore;
    button.textContent = state.isLoadingMatches ? 'Loading matches…' : 'Show more matches';
    const count = $('#matches-count');
    if (count) count.textContent = `Showing ${state.matches.length} of ${MATCH_MAX} picks`;
}

let searchTimer = null;

async function runSearch(query, seq) {
    try {
        const results = [];
        const limit = 100;
        let offset = 0;
        let hasMore = true;
        while (hasMore) {
            const data = await api(`/restaurants?q=${encodeURIComponent(query)}&offset=${offset}&limit=${limit}`);
            if (state.searchSeq !== seq) return;
            results.push(...data.restaurants);
            offset += data.restaurants.length;
            hasMore = Boolean(data.has_more) && data.restaurants.length > 0;
        }
        state.searchResults = results;
    } catch (e) {
        if (state.searchSeq !== seq) return;
        state.searchError = true;
    }
    state.searchLoading = false;
    renderMatches();
}

function handleSearchInput(value) {
    state.query = value;
    const query = value.trim();
    clearTimeout(searchTimer);
    const seq = ++state.searchSeq;
    if (!query) {
        state.searchLoading = false;
        state.searchError = false;
        state.searchResults = [];
        renderMatches();
        return;
    }
    state.searchLoading = true;
    state.searchError = false;
    renderMatches();
    searchTimer = setTimeout(() => runSearch(query, seq), 200);
}

function renderMatchesLoading() {
    const container = $('#recs-content');
    if (!state.query.trim()) {
        container.setAttribute('aria-busy', 'true');
        container.innerHTML = matchesSkeletonMarkup(Math.min(MATCH_BATCH, MATCH_MAX - state.matchOffset));
    }

    const button = $('#find-match-btn');
    button.disabled = true;
    button.textContent = 'Loading matches…';
}

async function loadMatches({ reset = false } = {}) {
    if (!state.currentUserId) return;
    if (state.isLoadingMatches) {
        if (reset) state.matchReload = true;
        return;
    }

    if (reset) {
        state.matches = [];
        state.matchOffset = 0;
        state.matchHasMore = true;
    }
    if (!state.matchHasMore) return;

    state.isLoadingMatches = true;
    renderMatchesLoading();

    try {
        const point = userPoint();
        const limit = Math.min(MATCH_BATCH, MATCH_MAX - state.matchOffset);
        const data = await api(
            `/recommendations/${state.currentUserId}?lat=${point.latitude}&lon=${point.longitude}` +
            `&limit=${limit}&offset=${state.matchOffset}`
        );
        state.matches = state.matches.concat(data);
        state.matchOffset = state.matches.length;
        state.matchHasMore = data.length > 0 && state.matches.length < MATCH_MAX;
    } catch (e) {
        state.matchHasMore = false;
        toast("Couldn't load your matches. Check your connection, then try again.", 'error');
    }

    state.isLoadingMatches = false;
    renderMatches();
    if (state.matchReload) {
        state.matchReload = false;
        loadMatches({ reset: true });
    }
}

/* ---------- Browse ---------- */
function createBrowseCard(r) {
    const card = document.createElement('article');
    card.className = 'rw th rw--tap restaurant-row';
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-label', r.name);
    const rating = r.average_rating ? `★ ${r.average_rating.toFixed(1)}` : 'New';

    card.innerHTML = `
        <div class="thumb" aria-hidden="true"></div>
        <div class="grow">
            <p class="title-3">${escapeHtml(r.name)}</p>
            <p class="foot">${escapeHtml(r.cuisine_type)} · ${escapeHtml(r.price_tier)} · ${rating}</p>
        </div>
        <span class="chev" aria-hidden="true">${CHEVRON}</span>`;

    openOnKey(card, () => showRestaurantDetail(r.id));
    return card;
}

async function loadRestaurants({ reset = false } = {}) {
    if (state.isLoadingBrowse) return;
    if (reset) resetBrowse();
    if (!reset && !state.browseHasMore) return;

    state.isLoadingBrowse = true;
    const container = $('#browse-content');
    container.setAttribute('aria-busy', 'true');

    if (!state.restaurants.length) {
        container.innerHTML = browseSkeletonMarkup(BROWSE_PAGE_SIZE);
    } else {
        const more = container.querySelector('.btn-outline');
        if (more) {
            more.disabled = true;
            more.textContent = 'Loading…';
        }
        container.insertAdjacentHTML('beforeend', browseSkeletonMarkup(3));
    }

    try {
        const result = await api(`/restaurants?offset=${state.browseOffset}&limit=${BROWSE_PAGE_SIZE}`);
        state.restaurants = state.restaurants.concat(result.restaurants);
        state.browseTotal = result.total;
        state.browseHasMore = result.has_more;
        state.browseOffset = state.restaurants.length;
        state.browseLoaded = true;
        renderBrowse();
    } catch (e) {
        container.removeAttribute('aria-busy');
        container.innerHTML = `<div class="empty-state"><h3>Couldn't load restaurants</h3><p>Check your connection, then try again.</p></div>`;
    }

    state.isLoadingBrowse = false;
    if (state.activeTab === 'map') updateMap();
}

function renderBrowse() {
    const container = $('#browse-content');
    container.removeAttribute('aria-busy');
    container.innerHTML = '';

    if (!state.restaurants.length) {
        container.innerHTML = '<div class="empty-state"><h3>No restaurants</h3><p>No restaurants are in the catalog yet.</p></div>';
        return;
    }

    const grid = document.createElement('div');
    grid.className = 'grp';
    state.restaurants.forEach((r) => grid.appendChild(createBrowseCard(r)));
    container.appendChild(grid);

    if (state.browseHasMore) {
        const more = document.createElement('button');
        more.className = 'btn btn-outline btn-block';
        more.textContent = 'Load more restaurants';
        more.addEventListener('click', () => loadRestaurants());
        container.appendChild(more);
    } else {
        const end = document.createElement('div');
        end.className = 'scroll-end';
        end.textContent = `That's all ${state.browseTotal} restaurants`;
        container.appendChild(end);
    }
}

/* ---------- Restaurant detail modal ---------- */
const MODAL_FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
let detailReturnFocus = null;

function closeRestaurantDetail() {
    const overlay = $('#modal-overlay');
    if (!overlay.classList.contains('active')) return;
    overlay.classList.remove('active');
    if (detailReturnFocus && detailReturnFocus.isConnected) detailReturnFocus.focus();
    detailReturnFocus = null;
}

function setStarRating(el, value) {
    el.dataset.rating = String(value);
    el.querySelectorAll('.star').forEach((s, index) => {
        const on = index < value;
        s.textContent = on ? '★' : '☆';
        s.classList.toggle('filled', on);
        if (s.tagName === 'BUTTON') s.setAttribute('aria-pressed', String(index === value - 1));
    });
}

function renderStars(rating, interactive = false) {
    const el = document.createElement('span');
    el.className = `stars${interactive ? ' stars-interactive' : ''}`;
    const full = Math.floor(rating || 0);

    if (interactive) {
        el.setAttribute('role', 'group');
        el.setAttribute('aria-label', 'Your rating');
    }

    for (let i = 1; i <= 5; i++) {
        const star = document.createElement(interactive ? 'button' : 'span');
        star.className = `star${i <= full ? ' filled' : ''}`;
        star.textContent = i <= full ? '★' : '☆';
        if (interactive) {
            star.type = 'button';
            star.dataset.value = String(i);
            star.setAttribute('aria-label', `Rate ${i} out of 5 stars`);
            star.setAttribute('aria-pressed', 'false');
            star.addEventListener('click', () => setStarRating(el, i));
        }
        el.appendChild(star);
    }

    if (interactive) el.dataset.rating = '0';
    return el;
}

async function showRestaurantDetail(restaurantId) {
    const overlay = $('#modal-overlay');
    const body = $('#modal-body');
    detailReturnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    $('#modal-title').textContent = 'Loading restaurant…';
    body.innerHTML = modalSkeletonMarkup();
    overlay.classList.add('active');
    $('#modal-close').focus();
    try {
        const r = await api(`/restaurants/${restaurantId}`);
        $('#modal-title').textContent = r.name;

        body.innerHTML = `
            <p>${escapeHtml(r.description || 'No description available.')}</p>
            <div class="modal-card">
                <div class="modal-detail-row"><span class="modal-detail-label">Cuisine</span><span class="modal-detail-value">${escapeHtml(r.cuisine_type)}</span></div>
                <div class="modal-detail-row"><span class="modal-detail-label">Price tier ($)</span><span class="modal-detail-value">${escapeHtml(r.price_tier)}</span></div>
                <div class="modal-detail-row"><span class="modal-detail-label">Dietary tags</span><span class="modal-detail-value">${escapeHtml((r.dietary_tags || []).join(', ') || 'None')}</span></div>
                <div class="modal-detail-row"><span class="modal-detail-label">Average rating</span><span class="modal-detail-value" id="detail-rating"></span></div>
            </div>
            <div class="modal-actions">
                <button class="btn btn-primary btn-block" id="start-order-btn">Start an order</button>
            </div>
            <div class="rating-section">
                <h3>Rate this restaurant</h3>
                <div id="rating-stars"></div>
                <button class="btn btn-outline" id="submit-rating-btn">Save rating</button>
            </div>`;

        $('#detail-rating').appendChild(renderStars(r.average_rating || 0));
        const interactive = renderStars(0, true);
        $('#rating-stars').appendChild(interactive);

        $('#start-order-btn').addEventListener('click', () => {
            closeRestaurantDetail();
            openOrder(r);
        });

        $('#submit-rating-btn').addEventListener('click', async () => {
            const rating = Number(interactive.dataset.rating);
            if (!rating) {
                toast('Choose a rating first', 'error');
                return;
            }
            try {
                await api('/ratings', {
                    method: 'POST',
                    body: JSON.stringify({
                        user_id: state.currentUserId,
                        restaurant_id: restaurantId,
                        rating,
                    }),
                });
                toast('Rating saved');
                closeRestaurantDetail();
                await loadMatches({ reset: true });
            } catch (e) {
                toast("Couldn't save your rating. Check your connection, then try again.", 'error');
            }
        });

    } catch (e) {
        closeRestaurantDetail();
        toast("Couldn't open this restaurant. Check your connection, then try again.", 'error');
    }
}

/* ---------- Map ---------- */
const mapState = { map: null, markers: [], userMarker: null, selected: null };

function markerIcon(kind) {
    const cls = kind === 'user' ? 'map-marker map-marker--user' : `map-marker map-marker--${kind}`;
    return L.divIcon({
        className: '',
        html: `<div class="${cls}"><span></span></div>`,
        iconSize: [24, 24],
        iconAnchor: [12, 12],
    });
}

function initMap() {
    if (mapState.map) return;
    const point = userPoint();
    mapState.map = L.map('map-container', {
        center: [point.latitude, point.longitude],
        zoom: 13,
        zoomControl: true,
    });
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; <a href="https://openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(mapState.map);
}

function clearMap() {
    if (!mapState.map) return;
    if (mapState.userMarker) {
        mapState.map.removeLayer(mapState.userMarker);
        mapState.userMarker = null;
    }
    mapState.markers.forEach((marker) => mapState.map.removeLayer(marker));
    mapState.markers = [];
}

function updateMap() {
    if (!mapState.map) return;
    clearMap();

    const point = userPoint();
    mapState.userMarker = L.marker([point.latitude, point.longitude], {
        icon: markerIcon('user'),
        zIndexOffset: 1000,
    }).addTo(mapState.map);
    mapState.userMarker.bindTooltip('You', { direction: 'top', offset: [0, -8] });

    document.querySelector('.map-legend').hidden = state.mapMode !== 'recs';

    const list = state.mapMode === 'recs' ? visibleMatches() : state.restaurants;

    list.forEach((r) => {
        if (r.latitude == null || r.longitude == null) return;
        const kind = state.mapMode === 'recs' ? strengthFor(r.score ?? 0) : 'plain';
        const marker = L.marker([r.latitude, r.longitude], { icon: markerIcon(kind) }).addTo(mapState.map);
        marker.bindTooltip(`${r.name} · ${r.cuisine_type}`, { direction: 'top', offset: [0, -8] });
        marker.on('click', () => selectMapRestaurant(r));
        mapState.markers.push(marker);
    });

    if (mapState.markers.length) {
        const group = L.featureGroup([mapState.userMarker, ...mapState.markers]);
        mapState.map.fitBounds(group.getBounds().pad(0.2));
    } else {
        mapState.map.setView([point.latitude, point.longitude], 13);
    }

    if (mapState.selected && !list.some((r) => r.id === mapState.selected.id)) {
        clearSelectedRestaurant();
    }
}

function clearSelectedRestaurant() {
    mapState.selected = null;
    $('#map-selected').innerHTML = '<p class="foot">Select a marker to see restaurant details.</p>';
}

function selectMapRestaurant(r) {
    mapState.selected = r;
    const isRecs = state.mapMode === 'recs';
    const strength = strengthFor(r.score ?? 0);
    const badge = isRecs ? `<span class="badge badge--${strength}">${STRENGTH_LABEL[strength]}</span>` : '';

    const host = $('#map-selected');
    host.innerHTML = `
        <div class="selected-head">
            <div>
                <p class="title-2">${escapeHtml(r.name)}</p>
                <p class="foot">${escapeHtml(matchMeta(r))}</p>
            </div>
            ${badge}
        </div>
        <button class="btn btn-primary btn-block" id="view-details-btn">View details</button>`;

    $('#view-details-btn').addEventListener('click', () => showRestaurantDetail(r.id));
}

/* ---------- Preferences wizard ---------- */
const CUISINE_OPTIONS = [
    'Italian', 'Mexican', 'Japanese', 'Chinese', 'Indian',
    'Thai', 'French', 'American', 'Greek', 'Korean',
    'Vietnamese', 'Middle Eastern', 'Spanish', 'Brazilian', 'Caribbean',
];

const DIETARY_OPTIONS = [
    { label: 'Vegetarian', value: 'vegetarian' },
    { label: 'Vegan', value: 'vegan' },
    { label: 'Halal', value: 'halal' },
    { label: 'Gluten-free', value: 'gluten-free' },
    { label: 'Dairy-free', value: 'dairy-free' },
    { label: 'Nut-free', value: 'nut-free' },
    { label: 'Pescatarian', value: 'pescatarian' },
];

const PRICE_OPTIONS = [
    { label: '$ · Inexpensive', value: '$' },
    { label: '$$ · Moderate', value: '$$' },
    { label: '$$$ · Expensive', value: '$$$' },
    { label: '$$$$ · Fine dining', value: '$$$$' },
];

const wizard = {
    step: 1,
    draft: { cuisines: new Set(), dietary: new Set(), prices: new Set(), radius: '25' },
};

const CHECK = '<svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true" style="stroke-width: 2.4"><path d="M5 12.5l4.5 4.5L19 7.5"></path></svg>';

const WIZARD_STEPS = [
    { title: 'What do you like to eat?', hint: 'Pick the cuisines you enjoy.', key: 'cuisines', options: () => CUISINE_OPTIONS.map((c) => ({ label: c, value: c })) },
    { title: 'Any dietary needs?', hint: 'We’ll hide anything that doesn’t fit.', key: 'dietary', options: () => DIETARY_OPTIONS },
    { title: 'What price range do you like?', hint: 'Choose your usual price range.', key: 'prices', options: () => PRICE_OPTIONS },
    {
        title: 'How far will you go?',
        hint: '',
        note: 'This distance filter only applies while the app is open. It is not saved to your account.',
        key: 'radius',
        options: () => [
            { label: 'Within 5 km', value: '5' },
            { label: 'Within 10 km', value: '10' },
            { label: 'Within 25 km', value: '25' },
        ],
        single: true,
    },
];

function openPreferences() {
    wizard.step = 1;
    wizard.draft.cuisines = new Set(state.prefs.preferred_cuisines || []);
    wizard.draft.dietary = new Set(state.prefs.dietary_restrictions || []);
    wizard.draft.prices = new Set(state.prefs.preferred_price_tiers || []);
    wizard.draft.radius = String(state.radiusKm);
    $('#wizard').hidden = false;
    $('#wizard-dock').hidden = false;
    $('#prefs-done').hidden = true;
    renderWizardStep();
    switchTab('preferences');
}

function backWizardStep() {
    if (wizard.step === 1) {
        switchTab('profile');
        return;
    }
    wizard.step -= 1;
    renderWizardStep();
}

function renderWizardStep() {
    const step = WIZARD_STEPS[wizard.step - 1];
    const selected = wizard.draft[step.key];
    const options = step.options();

    $('#step-label').textContent = `Step ${wizard.step} of 4`;
    const progress = $('#step-progress');
    progress.setAttribute('aria-valuenow', String(wizard.step));
    progress.querySelectorAll('i').forEach((seg, index) => seg.classList.toggle('on', index < wizard.step));
    $('#step-title').textContent = step.title;
    $('#step-hint').textContent = step.hint;
    $('#step-hint').hidden = !step.hint;
    $('#continue-btn').textContent = wizard.step === WIZARD_STEPS.length ? 'Save preferences' : 'Continue';
    $('#skip-step-btn').hidden = wizard.step === WIZARD_STEPS.length;
    const note = $('#step-note');
    note.hidden = !step.note;
    note.textContent = step.note || '';

    const content = $('#step-content');
    content.innerHTML = '';
    content.className = step.single ? 'chip-col' : 'chip-group';

    options.forEach((option) => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = step.single ? 'chip chip--row' : 'chip';
        const isSelected = step.single ? selected === option.value : selected.has(option.value);
        chip.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
        chip.innerHTML = step.single ? escapeHtml(option.label) : CHECK + escapeHtml(option.label);

        chip.addEventListener('click', () => {
            if (step.single) {
                wizard.draft[step.key] = option.value;
                content.querySelectorAll('.chip').forEach((other) => {
                    other.setAttribute('aria-pressed', String(other === chip));
                });
                return;
            }
            if (selected.has(option.value)) selected.delete(option.value);
            else selected.add(option.value);
            chip.setAttribute('aria-pressed', String(selected.has(option.value)));
        });

        content.appendChild(chip);
    });
}

async function savePreferences() {
    if (!state.currentUserId) return false;
    const payload = {
        preferred_cuisines: [...wizard.draft.cuisines],
        preferred_price_tiers: [...wizard.draft.prices],
        dietary_restrictions: [...wizard.draft.dietary],
    };
    try {
        state.prefs = await api(`/users/${state.currentUserId}/preferences`, {
            method: 'POST',
            body: JSON.stringify(payload),
        });
        state.radiusKm = Number(wizard.draft.radius);
        await loadMatches({ reset: true });
        if (state.activeTab === 'map') updateMap();
        toast('Preferences saved');
        return true;
    } catch (e) {
        toast("Couldn't save your preferences. Check your connection, then try again.", 'error');
        return false;
    }
}

async function nextWizardStep() {
    if (wizard.step < WIZARD_STEPS.length) {
        wizard.step += 1;
        renderWizardStep();
        return;
    }
    const saved = await savePreferences();
    if (!saved) return;
    $('#wizard').hidden = true;
    $('#wizard-dock').hidden = true;
    $('#prefs-done').hidden = false;
}

function skipWizardStep() {
    if (wizard.step < WIZARD_STEPS.length) {
        wizard.step += 1;
        renderWizardStep();
    }
}

/* ---------- Profile ---------- */
function renderProfile() {
    const name = state.currentUser?.name || 'there';
    const initial = name.trim().charAt(0).toUpperCase() || '?';
    $('#profile-greeting').textContent = name;
    $('#profile-email').textContent = state.currentUser?.email || '';
    $('#profile-avatar').textContent = initial;
    $('#home-menu-avatar').textContent = initial;
}

/* ---------- Origin dropdown ---------- */
const OD_SIDE_OFFSET = {
    top: { x: 0, y: 8 },
    bottom: { x: 0, y: -8 },
    left: { x: 8, y: 0 },
    right: { x: -8, y: 0 },
};

function initOriginDropdown(root, actions) {
    const trigger = root.querySelector('.od-trigger');
    const menu = root.querySelector('.od-menu');
    const offset = OD_SIDE_OFFSET[root.dataset.side] || OD_SIDE_OFFSET.bottom;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let leaving = null;

    const isOpen = () => root.classList.contains('is-open');

    function open() {
        if (leaving) {
            leaving.onfinish = null;
            leaving.oncancel = null;
            leaving.cancel();
            leaving = null;
        }
        if (isOpen()) return;
        root.classList.add('is-open');
        trigger.setAttribute('aria-expanded', 'true');
        menu.hidden = false;
        if (reduced) return;
        menu.animate(
            [
                { opacity: 0, transform: `translate(${offset.x}px, ${offset.y}px) scale(0.96)` },
                { opacity: 1, transform: 'translate(0, 0) scale(1)' },
            ],
            { duration: 240, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
        );
    }

    function close() {
        if (!isOpen()) return;
        root.classList.remove('is-open');
        trigger.setAttribute('aria-expanded', 'false');
        if (reduced) {
            menu.hidden = true;
            return;
        }
        leaving = menu.animate(
            [
                { opacity: 1, transform: 'translate(0, 0) scale(1)' },
                { opacity: 0, transform: `translate(${offset.x * 0.4}px, ${offset.y * 0.4}px) scale(0.97)` },
            ],
            { duration: 160, easing: 'cubic-bezier(0.2, 0, 0, 1)' }
        );
        leaving.onfinish = () => {
            leaving = null;
            if (!isOpen()) menu.hidden = true;
        };
        leaving.oncancel = () => {
            leaving = null;
            if (!isOpen()) menu.hidden = true;
        };
    }

    trigger.addEventListener('click', () => (isOpen() ? close() : open()));

    menu.querySelectorAll('.od-item').forEach((item) => {
        item.addEventListener('click', () => {
            const action = actions[item.dataset.action];
            close();
            if (action) action();
        });
    });

    document.addEventListener('mousedown', (event) => {
        if (isOpen() && !root.contains(event.target)) close();
    });
    document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && isOpen()) {
            close();
            trigger.focus();
        }
    });
}

/* ---------- Confirm order ---------- */
/**
 * @typedef {{ restaurantId: number, name: string, total: string }} OrderDraft
 * @typedef {(order: OrderDraft) => Promise<void>} OnConfirm
 */

/**
 * @param {{ label?: string, order: OrderDraft, onConfirm: OnConfirm, autoResetMs?: number, vibrateMs?: number }} options
 */
function createSlideToConfirm({ label = 'Slide to confirm demo order', order, onConfirm, autoResetMs = 2500, vibrateMs = 22 }) {
    const root = document.createElement('div');
    root.className = 'slide';
    root.setAttribute('role', 'slider');
    root.tabIndex = 0;
    root.setAttribute('aria-label', label);
    root.setAttribute('aria-valuemin', '0');
    root.setAttribute('aria-valuemax', '100');
    root.setAttribute('aria-valuenow', '0');
    root.innerHTML = `
        <div class="slide-track">
            <div class="slide-fill" aria-hidden="true"></div>
            <span class="slide-label">${escapeHtml(label)}</span>
            <div class="slide-thumb" aria-hidden="true">
                <span class="slide-arrow"><svg width="24" height="24" viewBox="0 0 24 24" style="stroke-width: 2.2"><path d="M9 5l7 7-7 7"></path></svg></span><span class="slide-check">✓</span>
            </div>
        </div>
        <button type="button" class="sr-only">Confirm demo order</button>`;

    const track = root.querySelector('.slide-track');
    const fill = root.querySelector('.slide-fill');
    const thumb = root.querySelector('.slide-thumb');
    const labelEl = root.querySelector('.slide-label');
    const hiddenButton = root.querySelector('.sr-only');

    let progress = 0;
    let dragging = false;
    let startX = 0;
    let committed = false;
    let resetTimer = null;

    /* 4px gap on both sides, same as the thumb's top and left offset. */
    const maxDistance = () => Math.max(track.clientWidth - thumb.offsetWidth - 8, 1);

    function render() {
        const x = progress * maxDistance();
        thumb.style.transform = `translateX(${x}px)`;
        fill.style.transform = `scaleX(${(x + thumb.offsetWidth) / track.clientWidth})`;
        labelEl.style.opacity = String(Math.max(0, 1 - progress * 1.5));
        root.setAttribute('aria-valuenow', String(Math.round(progress * 100)));
    }

    function setProgress(value) {
        progress = Math.min(1, Math.max(0, value));
        render();
    }

    async function confirm() {
        if (committed) return;
        committed = true;
        root.classList.add('is-confirmed');
        labelEl.textContent = 'Order confirmed';
        labelEl.style.opacity = '1';
        setProgress(1);

        if (typeof navigator.vibrate === 'function') navigator.vibrate(vibrateMs);

        try {
            await onConfirm(order);
        } finally {
            resetTimer = window.setTimeout(reset, autoResetMs);
        }
    }

    function reset() {
        committed = false;
        progress = 0;
        root.classList.remove('is-confirmed');
        labelEl.textContent = label;
        labelEl.style.opacity = '';
        thumb.style.transform = '';
        fill.style.transform = '';
        root.setAttribute('aria-valuenow', '0');
    }

    function onPointerDown(event) {
        if (committed) return;
        dragging = true;
        startX = event.clientX - progress * maxDistance();
        root.classList.add('is-dragging');
        thumb.setPointerCapture?.(event.pointerId);
    }

    function onPointerMove(event) {
        if (!dragging) return;
        setProgress((event.clientX - startX) / maxDistance());
    }

    function onPointerUp() {
        if (!dragging) return;
        dragging = false;
        root.classList.remove('is-dragging');
        if (progress >= 0.85) confirm();
        else setProgress(0);
    }

    function onKeyDown(event) {
        if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowRight') {
            event.preventDefault();
            confirm();
        }
    }

    thumb.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    root.addEventListener('keydown', onKeyDown);
    hiddenButton.addEventListener('click', confirm);

    return {
        element: root,
        destroy() {
            window.clearTimeout(resetTimer);
            window.removeEventListener('pointermove', onPointerMove);
            window.removeEventListener('pointerup', onPointerUp);
            window.removeEventListener('pointercancel', onPointerUp);
        },
    };
}

/** @type {OnConfirm} */
async function mockOnConfirm(order) {
    await new Promise((resolve) => window.setTimeout(resolve, 350));
    $('#order-scrim').hidden = true;
    $('#order-sheet').hidden = true;
    $('#order-dock').hidden = true;
    $('#order-done-text').textContent = `${order.name} has your order. This is a demo order — no payment was taken.`;
    $('#order-confirmed').hidden = false;
    toast(`Order placed at ${order.name}. Demo only — no payment was taken.`);
}

let slide = null;
let orderPlaced = false;

function openOrder(restaurant) {
    orderPlaced = false;

    $('#order-summary').innerHTML = `
        <div class="rw">
            <div class="grow">
                <p class="title-3">${escapeHtml(restaurant.name)}</p>
                <p class="foot">${escapeHtml(restaurant.cuisine_type)} · ${escapeHtml(restaurant.price_tier)}</p>
            </div>
        </div>
        <div class="rw" style="min-height: 48px"><span class="grow foot">1 × Meal for one</span><span class="foot">${PLACEHOLDER_TOTAL}</span></div>
        <div class="rw" style="min-height: 48px"><span class="grow title-3">Total</span><span class="title-3">${PLACEHOLDER_TOTAL}</span></div>`;

    $('#order-scrim').hidden = false;
    $('#order-sheet').hidden = false;
    $('#order-dock').hidden = false;
    $('#charge-note').hidden = false;
    $('#charge-note').textContent = `Demo total: ${PLACEHOLDER_TOTAL}. No payment will be taken.`;
    $('#order-confirmed').hidden = true;

    const host = $('#slide-slot');
    if (slide) slide.destroy();
    host.innerHTML = '';
    slide = createSlideToConfirm({
        label: 'Slide to confirm demo order',
        order: {
            restaurantId: restaurant.id,
            name: restaurant.name,
            total: PLACEHOLDER_TOTAL,
        },
        onConfirm: async (order) => {
            if (orderPlaced) return;
            orderPlaced = true;
            await mockOnConfirm(order);
        },
    });
    host.appendChild(slide.element);

    switchTab('order');
}

/* ---------- Init ---------- */
document.addEventListener('DOMContentLoaded', () => {
    /* iOS Safari shows :active styles only after a touch listener exists. */
    document.addEventListener('touchstart', () => {}, { passive: true });
    initTheme();
    updateLocationLabel();
    loadDemoHint();

    $$('.tab').forEach((item) => {
        item.addEventListener('click', () => switchTab(item.dataset.tab));
    });

    $('#find-match-btn').addEventListener('click', () => loadMatches());

    $('#match-search').addEventListener('input', (event) => {
        handleSearchInput(event.target.value);
    });

    const mapModeButtons = $$('.segmented-btn[data-map-mode]');
    mapModeButtons.forEach((button) => {
        button.addEventListener('click', () => {
            mapModeButtons.forEach((other) => {
                other.classList.remove('active');
                other.setAttribute('aria-pressed', 'false');
            });
            button.classList.add('active');
            button.setAttribute('aria-pressed', 'true');
            state.mapMode = button.dataset.mapMode;
            clearSelectedRestaurant();
            if (state.mapMode === 'browse' && !state.browseLoaded) loadRestaurants({ reset: true });
            else updateMap();
        });
    });

    $('#open-prefs-btn').addEventListener('click', openPreferences);
    $('#open-about-btn').addEventListener('click', () => switchTab('about'));
    $('#prefs-back').addEventListener('click', backWizardStep);
    $('#about-back').addEventListener('click', () => switchTab('profile'));
    const logOut = async () => {
        try {
            await fetch('/auth/logout', {
                method: 'POST',
                headers: { Authorization: `Bearer ${sessionToken()}` },
            });
        } catch (e) {
            /* the token is thrown away either way */
        }
        endSession();
    };
    $('#logout-btn').addEventListener('click', logOut);
    initOriginDropdown($('#home-menu'), {
        profile: () => switchTab('profile'),
        preferences: openPreferences,
        about: () => switchTab('about'),
        logout: logOut,
    });
    $('#skip-step-btn').addEventListener('click', skipWizardStep);
    $('#continue-btn').addEventListener('click', nextWizardStep);
    $('#see-matches-btn').addEventListener('click', () => switchTab('matches'));

    $('#add-person-btn').addEventListener('click', () => $('#register-overlay').classList.add('active'));
    $('#register-close').addEventListener('click', () => $('#register-overlay').classList.remove('active'));
    $('#register-overlay').addEventListener('click', (event) => {
        if (event.target === event.currentTarget) event.currentTarget.classList.remove('active');
    });

    $('#register-form').addEventListener('submit', async (event) => {
        event.preventDefault();
        const button = $('#register-submit');
        const lat = parseFloat($('#reg-lat').value);
        const lon = parseFloat($('#reg-lon').value);
        button.disabled = true;
        button.textContent = 'Creating…';
        try {
            const session = await createAccount({
                name: $('#reg-name').value.trim(),
                email: $('#reg-email').value.trim(),
                password: $('#reg-password').value,
                latitude: Number.isFinite(lat) ? lat : null,
                longitude: Number.isFinite(lon) ? lon : null,
            });
            localStorage.setItem(TOKEN_KEY, session.token);
            resetPasswordToggles();
            $('#register-form').reset();
            $('#register-overlay').classList.remove('active');
            setCurrentUser(session.user);
            toast(`Welcome, ${session.user.name}`);
        } catch (e) {
            toast(plainError(e, "Couldn't create the account. Check your connection, then try again."), 'error');
        }
        button.disabled = false;
        button.textContent = 'Create account';
    });

    const detailOverlay = $('#modal-overlay');
    detailOverlay.addEventListener('click', (event) => {
        if (event.target === event.currentTarget) closeRestaurantDetail();
    });
    $('#modal-close').addEventListener('click', () => closeRestaurantDetail());
    document.addEventListener('keydown', (event) => {
        if (!detailOverlay.classList.contains('active')) return;
        if (event.key === 'Escape') {
            event.preventDefault();
            closeRestaurantDetail();
            return;
        }
        if (event.key !== 'Tab') return;
        const items = Array.from(detailOverlay.querySelectorAll(MODAL_FOCUSABLE))
            .filter((el) => el.offsetParent !== null);
        if (!items.length) {
            event.preventDefault();
            return;
        }
        const first = items[0];
        const last = items[items.length - 1];
        const inside = detailOverlay.contains(document.activeElement);
        if (event.shiftKey && (!inside || document.activeElement === first)) {
            event.preventDefault();
            last.focus();
        } else if (!event.shiftKey && (!inside || document.activeElement === last)) {
            event.preventDefault();
            first.focus();
        }
    });

    $('#order-back').addEventListener('click', () => switchTab('matches'));
    $('#back-to-matches').addEventListener('click', () => switchTab('matches'));

    window.addEventListener('resize', () => {
        if (mapState.map) mapState.map.invalidateSize();
    });

    $('#get-started-btn').addEventListener('click', () => showAuth('login'));
    $('#auth-back').addEventListener('click', showLanding);
    $('#auth-alt-btn').addEventListener('click', () => {
        showAuthError('');
        setAuthMode(state.authMode === 'login' ? 'signup' : 'login');
    });
    $('#login-form').addEventListener('submit', submitLogin);
    $('#signup-form').addEventListener('submit', submitSignup);
    $('#forgot-link').addEventListener('click', () => showAuth('forgot'));
    $('#forgot-form').addEventListener('submit', submitForgot);
    $('#reset-form').addEventListener('submit', submitReset);
    $('#forgot-back').addEventListener('click', () => showAuth('login'));
    $('#reset-back').addEventListener('click', () => showAuth('login'));
    initPasswordToggles();

    const resetToken = new URLSearchParams(location.search).get('reset');
    if (resetToken) {
        state.resetToken = resetToken;
        showAuth('reset');
    } else if (sessionToken()) loadSession();
    else showLanding();
});
