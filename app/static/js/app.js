/* ==============================
   FlavorMatch — app JS
   ============================== */

const LOCATION_LABEL = 'Nairobi';
const HOME_POINT = { latitude: -1.2921, longitude: 36.8219 };
const THEME_KEY = 'flavormatch.theme';
const TOKEN_KEY = 'flavormatch.token';
const PLACEHOLDER_TOTAL = 'KES 1,500';
const MATCH_MAX = 7;
const MATCH_BATCH = 3;
const BROWSE_PAGE_SIZE = 12;

const state = {
    currentUserId: null,
    currentUser: null,
    prefs: { preferred_cuisines: [], preferred_price_tiers: [], dietary_restrictions: [] },

    matches: [],
    matchOffset: 0,
    matchHasMore: true,
    isLoadingMatches: false,
    query: '',
    radiusKm: 25,

    restaurants: [],
    browseOffset: 0,
    browseTotal: 0,
    browseHasMore: true,
    isLoadingBrowse: false,
    browseLoaded: false,

    mapMode: 'recs',
    activeTab: 'matches',
};

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => document.querySelectorAll(sel);

/* ---------- API ---------- */
function sessionToken() {
    return localStorage.getItem(TOKEN_KEY) || '';
}

const SESSION_ENDED_KEY = 'flavormatch.sessionEnded';

function showSessionEnded() {
    const overlay = $('#session-overlay');
    if (overlay) overlay.classList.add('active');
}

function endSession(reason = '') {
    localStorage.removeItem(TOKEN_KEY);
    try {
        if (reason) sessionStorage.setItem(SESSION_ENDED_KEY, reason);
    } catch (e) {
        /* the message is a nicety; the redirect still works */
    }
    window.location.replace('/login');
    // If the page is still here later, the redirect did not happen. Show a way out.
    setTimeout(() => {
        if (!document.hidden) showSessionEnded();
    }, 1200);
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

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[ch]));
}

function truncate(text, max) {
    const value = String(text ?? '');
    return value.length > max ? `${value.slice(0, max).trimEnd()}…` : value;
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
    const u = state.currentUser;
    if (u && u.latitude != null && u.longitude != null) {
        return { latitude: u.latitude, longitude: u.longitude };
    }
    return HOME_POINT;
}

function strengthFor(score) {
    if (score >= 0.5) return 'strong';
    if (score >= 0.25) return 'fair';
    return 'weak';
}

const STRENGTH_LABEL = { strong: 'Strong match', fair: 'Fair match', weak: 'Weak match' };

/* ---------- Theme ---------- */
function currentTheme() {
    return document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
}

function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    const toggle = $('#dark-mode-switch');
    if (toggle) toggle.setAttribute('aria-checked', theme === 'dark' ? 'true' : 'false');
}

function initTheme() {
    applyTheme(currentTheme());
    $('#dark-mode-switch').addEventListener('click', () => {
        const next = currentTheme() === 'dark' ? 'light' : 'dark';
        localStorage.setItem(THEME_KEY, next);
        applyTheme(next);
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

    $$('.nav-item, .tab-item').forEach((item) => {
        const isActive = item.dataset.tab === tab || (tab === 'preferences' && item.dataset.tab === 'profile');
        item.classList.toggle('active', isActive);
        if (item.classList.contains('tab-item')) {
            if (isActive) item.setAttribute('aria-current', 'page');
            else item.removeAttribute('aria-current');
        }
    });

    document.body.classList.toggle('tabbar-hidden', tab === 'order');
    $('.main-content')?.scrollTo(0, 0);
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
        if (e.sessionEnded) {
            showSessionEnded();
            return;
        }
        toast(`Could not load your account: ${e.message}`, 'error');
    }
}

function setCurrentUser(user) {
    state.currentUserId = user.id;
    state.currentUser = user;

    renderProfile();

    const loc = $('#user-location');
    if (loc) {
        loc.textContent = user.latitude != null && user.longitude != null
            ? `📍 ${user.latitude.toFixed(4)}, ${user.longitude.toFixed(4)}`
            : '📍 Location not set';
    }

    resetBrowse();
    loadPreferences();
    loadMatches({ reset: true });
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
        toast(`Could not load preferences: ${e.message}`, 'error');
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

function skeletonMarkup() {
    return `
        <article class="match-card skeleton-card" aria-hidden="true">
            <div class="sk sk--title"></div>
            <div class="sk sk--line"></div>
            <div class="sk sk--line"></div>
            <div class="sk sk--short"></div>
        </article>`;
}

function matchCard(r, isTop) {
    const strength = strengthFor(r.score ?? 0);
    const badge = isTop ? 'Strong match' : STRENGTH_LABEL[strength];
    const tags = (r.dietary_tags || [])
        .slice(0, 3)
        .map((tag) => `<span class="chip-static">${escapeHtml(tag)}</span>`)
        .join('');
    const rating = r.average_rating ? `★ ${r.average_rating.toFixed(1)}` : 'New';

    return `
        <article class="match-card${isTop ? ' match-card--top' : ''}" data-id="${r.id}" tabindex="0" role="button"
                 aria-label="${escapeHtml(r.name)}, ${badge}">
            <div class="match-head">
                <div>
                    <h3 class="match-name">${escapeHtml(r.name)}</h3>
                    <p class="match-meta">${escapeHtml(r.cuisine_type)} · ${escapeHtml(r.price_tier)}</p>
                </div>
                <span class="badge badge--${isTop ? 'strong' : strength}">${badge}</span>
            </div>
            ${r.description ? `<p class="match-desc">${escapeHtml(truncate(r.description, 96))}</p>` : ''}
            <div class="match-tags">${tags}</div>
            <div class="match-foot"><span>${rating}</span><span>${Math.round((r.score ?? 0) * 100)}% match</span></div>
        </article>`;
}

function renderMatches() {
    const container = $('#recs-content');
    const button = $('#find-match-btn');
    container.removeAttribute('aria-busy');

    if (!state.matches.length) {
        container.innerHTML = `
            <div class="empty-state">
                <div class="empty-icon" aria-hidden="true">🍽️</div>
                <h3>No matches yet</h3>
                <p>Add your preferences to get personalized picks.</p>
            </div>`;
    } else {
        const list = visibleMatches();
        container.innerHTML = list.length
            ? list.map((r, index) => matchCard(r, index === 0 && !state.query)).join('')
            : `<div class="empty-state"><h3>No matches for that search</h3><p>Try another name or cuisine.</p></div>`;

        container.querySelectorAll('.match-card[data-id]').forEach((card) => {
            const open = () => showRestaurantDetail(Number(card.dataset.id));
            card.addEventListener('click', open);
            card.addEventListener('keydown', (event) => {
                if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    open();
                }
            });
        });
    }

    button.disabled = state.isLoadingMatches || !state.matchHasMore;
    button.textContent = state.isLoadingMatches ? 'Finding matches…' : 'Find my next match';
    $('#matches-count').textContent = `${state.matches.length} of ${MATCH_MAX}`;
}

function renderMatchesLoading() {
    const container = $('#recs-content');
    container.setAttribute('aria-busy', 'true');
    container.innerHTML = skeletonMarkup().repeat(Math.min(MATCH_BATCH, MATCH_MAX - state.matchOffset));

    const button = $('#find-match-btn');
    button.disabled = true;
    button.textContent = 'Finding matches…';
}

async function loadMatches({ reset = false } = {}) {
    if (!state.currentUserId) return;
    if (state.isLoadingMatches) return;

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
        toast(`Could not load matches: ${e.message}`, 'error');
    }

    state.isLoadingMatches = false;
    renderMatches();
}

/* ---------- Browse ---------- */
function createBrowseCard(r) {
    const card = document.createElement('article');
    card.className = 'restaurant-card';
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-label', r.name);
    const tags = (r.dietary_tags || [])
        .map((tag) => `<span class="tag">${escapeHtml(tag)}</span>`)
        .join('');

    card.innerHTML = `
        <div class="restaurant-card-top">
            <div class="restaurant-name">
                <span>${escapeHtml(r.name)}</span>
                <span class="price-tier">${escapeHtml(r.price_tier)}</span>
            </div>
            <span class="restaurant-cuisine">${escapeHtml(r.cuisine_type)}</span>
            <div class="restaurant-meta">
                <span>★ ${r.average_rating ? r.average_rating.toFixed(1) : '—'}</span>
                <span>${truncate(r.description || '', 70)}</span>
            </div>
        </div>
        <div class="restaurant-tags">${tags}</div>`;

    card.addEventListener('click', () => showRestaurantDetail(r.id));
    card.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            showRestaurantDetail(r.id);
        }
    });
    return card;
}

async function loadRestaurants({ reset = false } = {}) {
    if (state.isLoadingBrowse) return;
    if (reset) resetBrowse();
    if (!reset && !state.browseHasMore) return;

    state.isLoadingBrowse = true;
    const container = $('#browse-content');

    if (!state.restaurants.length) {
        container.innerHTML = '<div class="loading"><div class="spinner"></div><span>Loading restaurants…</span></div>';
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
        container.innerHTML = `<div class="empty-state"><h3>Could not load restaurants</h3><p>${escapeHtml(e.message)}</p></div>`;
    }

    state.isLoadingBrowse = false;
    if (state.activeTab === 'map') updateMap();
}

function renderBrowse() {
    const container = $('#browse-content');
    container.innerHTML = '';

    if (!state.restaurants.length) {
        container.innerHTML = '<div class="empty-state"><h3>No restaurants</h3></div>';
        return;
    }

    const grid = document.createElement('div');
    grid.className = 'restaurant-grid';
    state.restaurants.forEach((r) => grid.appendChild(createBrowseCard(r)));
    container.appendChild(grid);

    if (state.browseHasMore) {
        const more = document.createElement('button');
        more.className = 'btn btn-outline btn-block';
        more.style.marginTop = '20px';
        more.textContent = 'Load more restaurants';
        more.addEventListener('click', () => loadRestaurants());
        container.appendChild(more);
    } else {
        const end = document.createElement('div');
        end.className = 'scroll-end';
        end.textContent = `All ${state.browseTotal} restaurants loaded`;
        container.appendChild(end);
    }
}

/* ---------- Restaurant detail modal ---------- */
function renderStars(rating, interactive = false) {
    const el = document.createElement('span');
    el.className = `stars${interactive ? ' stars-interactive' : ''}`;
    const full = Math.floor(rating || 0);

    for (let i = 1; i <= 5; i++) {
        const star = document.createElement('span');
        star.className = `star${i <= full ? ' filled' : ''}`;
        star.textContent = i <= full ? '★' : '☆';
        if (interactive) {
            star.dataset.value = String(i);
            star.addEventListener('click', () => {
                el.dataset.rating = String(i);
                el.querySelectorAll('.star').forEach((s, index) => {
                    s.textContent = index < i ? '★' : '☆';
                    s.classList.toggle('filled', index < i);
                });
            });
        }
        el.appendChild(star);
    }

    if (interactive) el.dataset.rating = '0';
    return el;
}

async function showRestaurantDetail(restaurantId) {
    try {
        const r = await api(`/restaurants/${restaurantId}`);
        const overlay = $('#modal-overlay');
        const body = $('#modal-body');
        $('#modal-title').textContent = r.name;

        body.innerHTML = `
            <p>${escapeHtml(r.description || 'No description available.')}</p>
            <div class="modal-detail-row"><span class="modal-detail-label">Cuisine</span><span class="modal-detail-value">${escapeHtml(r.cuisine_type)}</span></div>
            <div class="modal-detail-row"><span class="modal-detail-label">Price tier</span><span class="modal-detail-value">${escapeHtml(r.price_tier)}</span></div>
            <div class="modal-detail-row"><span class="modal-detail-label">Dietary tags</span><span class="modal-detail-value">${escapeHtml((r.dietary_tags || []).join(', ') || 'None')}</span></div>
            <div class="modal-detail-row"><span class="modal-detail-label">Average rating</span><span class="modal-detail-value" id="detail-rating"></span></div>
            <div class="modal-actions">
                <button class="btn btn-outline btn-block" id="start-order-btn">Start an order</button>
            </div>
            <div class="rating-section">
                <h3>Rate this restaurant</h3>
                <div id="rating-stars"></div>
                <button class="btn btn-outline" id="submit-rating-btn">Submit rating</button>
            </div>`;

        $('#detail-rating').appendChild(renderStars(r.average_rating || 0));
        const interactive = renderStars(0, true);
        $('#rating-stars').appendChild(interactive);

        $('#start-order-btn').addEventListener('click', () => {
            overlay.classList.remove('active');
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
                overlay.classList.remove('active');
                await loadMatches({ reset: true });
            } catch (e) {
                toast(`Could not save rating: ${e.message}`, 'error');
            }
        });

        overlay.classList.add('active');
    } catch (e) {
        toast(`Could not open restaurant: ${e.message}`, 'error');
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
    $('#map-selected').innerHTML = '<p class="muted map-selected-empty">Select a marker to see restaurant details.</p>';
}

function selectMapRestaurant(r) {
    mapState.selected = r;
    const isRecs = state.mapMode === 'recs';
    const strength = strengthFor(r.score ?? 0);
    const badge = isRecs ? `<span class="badge badge--${strength}">${STRENGTH_LABEL[strength]}</span>` : '';

    const host = $('#map-selected');
    host.innerHTML = `
        <article class="selected-card">
            <div class="selected-head">
                <div>
                    <h3 class="match-name">${escapeHtml(r.name)}</h3>
                    <p class="selected-meta">${escapeHtml(r.cuisine_type)} · ${escapeHtml(r.price_tier)} · ★ ${r.average_rating ? r.average_rating.toFixed(1) : '—'}</p>
                </div>
                ${badge}
            </div>
            <button class="btn btn-primary btn-block selected-action" id="view-details-btn">View details</button>
        </article>`;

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
    { label: '$ · Budget', value: '$' },
    { label: '$$ · Moderate', value: '$$' },
    { label: '$$$ · Pricey', value: '$$$' },
    { label: '$$$$ · Fine dining', value: '$$$$' },
];

const wizard = {
    step: 1,
    draft: { cuisines: new Set(), dietary: new Set(), prices: new Set(), radius: '25' },
};

const WIZARD_STEPS = [
    { title: 'Cuisines', hint: 'Pick the cuisines you enjoy.', key: 'cuisines', options: () => CUISINE_OPTIONS.map((c) => ({ label: c, value: c })) },
    { title: 'Dietary', hint: 'Tell us what you can eat.', key: 'dietary', options: () => DIETARY_OPTIONS },
    { title: 'Price', hint: 'Choose your usual budget.', key: 'prices', options: () => PRICE_OPTIONS },
    {
        title: 'Location',
        hint: 'How far will you travel?',
        note: 'This distance filter only applies while the app is open. It is not saved to your account.',
        key: 'radius',
        options: () => [
            { label: 'Nearby (5 km)', value: '5' },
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
    $('#prefs-done').hidden = true;
    renderWizardStep();
    switchTab('preferences');
}

function renderWizardStep() {
    const step = WIZARD_STEPS[wizard.step - 1];
    const selected = wizard.draft[step.key];
    const options = step.options();

    $('#step-label').textContent = `Step ${wizard.step} of 4`;
    const progress = $('#step-progress');
    progress.setAttribute('aria-valuenow', String(wizard.step));
    $('#step-progress-fill').style.width = `${(wizard.step / 4) * 100}%`;
    $('#step-title').textContent = step.title;
    $('#step-hint').textContent = step.hint;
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
        chip.innerHTML = step.single && option.hint
            ? `<span>${escapeHtml(option.label)}</span><span class="chip-hint">${escapeHtml(option.hint)}</span>`
            : escapeHtml(option.label);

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
    if (!state.currentUserId) return;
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
    } catch (e) {
        toast(`Could not save preferences: ${e.message}`, 'error');
    }
}

async function nextWizardStep() {
    if (wizard.step < WIZARD_STEPS.length) {
        wizard.step += 1;
        renderWizardStep();
        return;
    }
    await savePreferences();
    $('#wizard').hidden = true;
    $('#prefs-done').hidden = false;
    window.scrollTo(0, 0);
}

/* ---------- Profile ---------- */
function renderProfile() {
    const name = state.currentUser?.name || 'there';
    $('#profile-greeting').textContent = `Hi, ${name}`;
    $('#topbar-user').textContent = state.currentUser?.email || '';
    $('#profile-email').textContent = state.currentUser?.email || '';
    const initial = name.trim().charAt(0).toUpperCase() || '?';
    $('#profile-avatar').textContent = initial;
    $$('[data-avatar]').forEach((el) => { el.textContent = initial; });
}

/* ---------- Confirm order ---------- */
/**
 * @typedef {{ restaurantId: number, name: string, total: string }} OrderDraft
 * @typedef {(order: OrderDraft) => Promise<void>} OnConfirm
 */

/**
 * @param {{ label?: string, order: OrderDraft, onConfirm: OnConfirm, autoResetMs?: number, vibrateMs?: number }} options
 */
function createSlideToConfirm({ label = 'Slide to confirm', order, onConfirm, autoResetMs = 2500, vibrateMs = 22 }) {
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
                <span class="slide-arrow">→</span><span class="slide-check">✓</span>
            </div>
        </div>
        <button type="button" class="sr-only">Confirm order</button>`;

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

    const maxDistance = () => Math.max(track.clientWidth - thumb.offsetWidth - 10, 1);

    function render() {
        const x = progress * maxDistance();
        thumb.style.transform = `translateX(${x}px)`;
        fill.style.width = `${x + thumb.offsetWidth}px`;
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
        fill.style.width = '';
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
    $('#charge-note').hidden = true;
    $('#order-confirmed').hidden = false;
    toast(`Order placed at ${order.name}. Demo only — no payment was taken.`);
}

let slide = null;
let orderPlaced = false;

function openOrder(restaurant) {
    orderPlaced = false;

    $('#order-summary').innerHTML = `
        <p class="summary-title">${escapeHtml(restaurant.name)}</p>
        <p class="summary-note">${escapeHtml(restaurant.cuisine_type)} · ${escapeHtml(restaurant.price_tier)}</p>
        <div class="summary-row"><span>1 × Meal for one</span><span>${PLACEHOLDER_TOTAL}</span></div>
        <div class="summary-row summary-row--total"><span>Total</span><span>${PLACEHOLDER_TOTAL}</span></div>
        <p class="summary-note">Sample amount. Prices are not in the API yet.</p>`;

    $('#charge-note').hidden = false;
    $('#charge-note').textContent = `You'll be charged ${PLACEHOLDER_TOTAL}`;
    $('#order-confirmed').hidden = true;

    const host = $('#slide-slot');
    if (slide) slide.destroy();
    host.innerHTML = '';
    slide = createSlideToConfirm({
        label: 'Slide to confirm',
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
    if (!sessionToken()) {
        window.location.replace('/login');
        return;
    }

    initTheme();
    $('#location-label').textContent = LOCATION_LABEL;

    $$('.nav-item, .tab-item').forEach((item) => {
        item.addEventListener('click', () => switchTab(item.dataset.tab));
    });

    $('#find-match-btn').addEventListener('click', () => loadMatches());

    $('#match-search').addEventListener('input', (event) => {
        state.query = event.target.value;
        renderMatches();
    });

    $$('.segmented-btn').forEach((button) => {
        button.addEventListener('click', () => {
            $$('.segmented-btn').forEach((other) => {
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
    $('#logout-btn').addEventListener('click', async () => {
        try {
            await fetch('/auth/logout', {
                method: 'POST',
                headers: { Authorization: `Bearer ${sessionToken()}` },
            });
        } catch (e) {
            /* the token is thrown away either way */
        }
        endSession();
    });
    $('#skip-step-btn').addEventListener('click', nextWizardStep);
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
        const name = $('#reg-name').value.trim();
        const email = $('#reg-email').value.trim();
        const password = $('#reg-password').value;
        const lat = parseFloat($('#reg-lat').value);
        const lon = parseFloat($('#reg-lon').value);

        if (!name || !email || !password) {
            toast('Name, email and password are required', 'error');
            return;
        }

        if (password.length < 8) {
            toast('Use at least 8 characters for the password', 'error');
            return;
        }

        button.disabled = true;
        button.textContent = 'Creating…';
        try {
            const user = await api('/users', {
                method: 'POST',
                body: JSON.stringify({
                    name,
                    email,
                    password,
                    latitude: Number.isFinite(lat) ? lat : null,
                    longitude: Number.isFinite(lon) ? lon : null,
                }),
            });
            const login = await fetch('/auth/login', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email: user.email, password }),
            });
            if (!login.ok) throw new Error('Account made, but the login failed. Log in again.');
            const session = await login.json();

            localStorage.setItem(TOKEN_KEY, session.token);
            localStorage.removeItem('flavormatch.userId');
            localStorage.removeItem('flavormatch.userName');
            $('#register-form').reset();
            $('#register-overlay').classList.remove('active');
            setCurrentUser(session.user);
            toast(`Welcome, ${session.user.name}`);
        } catch (e) {
            toast(e.message, 'error');
        }
        button.disabled = false;
        button.textContent = 'Create person';
    });

    const detailOverlay = $('#modal-overlay');
    detailOverlay.addEventListener('click', (event) => {
        if (event.target === event.currentTarget) detailOverlay.classList.remove('active');
    });
    $('#modal-close').addEventListener('click', () => detailOverlay.classList.remove('active'));

    $('#order-back').addEventListener('click', () => switchTab('matches'));
    $('#back-to-matches').addEventListener('click', () => switchTab('matches'));

    window.addEventListener('resize', () => {
        if (mapState.map) mapState.map.invalidateSize();
    });

    loadSession();
});
