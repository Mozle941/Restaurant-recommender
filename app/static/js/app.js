/* ==============================
   Restaurant Recommender — App JS
   ============================== */

// ── State ──────────────────────────────────────────────────────────────────
const state = {
    users: [],
    currentUserId: null,
    currentUser: null,
    prefs: { preferred_cuisines: [], preferred_price_tiers: [], dietary_restrictions: [] },

    // Recommendations
    recommendations: [],
    recsOffset: 0,
    recsHasMore: true,
    isLoadingRecs: false,

    // Browse (all restaurants)
    browseRestaurants: [],
    browseOffset: 0,
    browseHasMore: true,
    browseTotal: 0,
    isLoadingBrowse: false,

    // Map
    mapMode: 'recs',       // 'recs' | 'browse'
    mapInitialized: false,

    activeTab: 'recommendations',
    searchQuery: '',
    quickFilters: new Set(),
};

// ── Leaflet map instance ──────────────────────────────────────────────────
let _map = null;
let _userMarker = null;
let _restaurantMarkers = [];

// ── DOM refs ───────────────────────────────────────────────────────────────
let $ = (sel) => document.querySelector(sel);
let $$ = (sel) => document.querySelectorAll(sel);

// ── API helper ─────────────────────────────────────────────────────────────
async function api(url, options = {}) {
    const resp = await fetch(url, {
        headers: { 'Content-Type': 'application/json', ...options.headers },
        ...options,
    });
    if (!resp.ok) {
        const err = await resp.json().catch(() => ({ detail: resp.statusText }));
        throw new Error(err.detail || `HTTP ${resp.status}`);
    }
    return resp.json();
}

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[char]));
}

function gradientIndex(value) {
    return [...String(value || 'FlavorMatch')].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 4;
}

function distanceKm(restaurant) {
    const user = state.currentUser;
    if (!user || user.latitude == null || user.longitude == null || restaurant.latitude == null || restaurant.longitude == null) return null;
    const radians = (degrees) => degrees * Math.PI / 180;
    const dLat = radians(restaurant.latitude - user.latitude);
    const dLon = radians(restaurant.longitude - user.longitude);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(radians(user.latitude)) * Math.cos(radians(restaurant.latitude)) * Math.sin(dLon / 2) ** 2;
    return 12742 * Math.asin(Math.sqrt(a));
}

function formatDistance(restaurant) {
    const distance = distanceKm(restaurant);
    if (distance == null) return '';
    return distance < 1 ? `${Math.round(distance * 1000)} m away` : `${distance.toFixed(1)} km away`;
}

const QUICK_FILTERS = [
    { id: 'strong', label: 'Strong match (70%+)' },
    { id: 'cuisine', label: 'Your cuisines' },
    { id: 'diet', label: 'Your dietary needs' },
    { id: 'budget', label: 'Budget ($–$$)' },
    { id: 'near', label: 'Under 3 km' },
];

function matchesQuickFilter(filterId, restaurant) {
    const cuisines = state.prefs.preferred_cuisines || [];
    const diets = (state.prefs.dietary_restrictions || []).map((item) => item.toLowerCase());
    const tags = (restaurant.dietary_tags || []).map((item) => String(item).toLowerCase());
    if (filterId === 'strong') return (restaurant.score || 0) >= 0.7;
    if (filterId === 'cuisine') return cuisines.includes(restaurant.cuisine_type);
    if (filterId === 'diet') return tags.some((tag) => diets.includes(tag));
    if (filterId === 'budget') return ['$','$$'].includes(restaurant.price_tier);
    if (filterId === 'near') return (distanceKm(restaurant) ?? Infinity) < 3;
    return true;
}

// ── Toast ──────────────────────────────────────────────────────────────────
function toast(msg, type = 'success') {
    const container = $('#toast-container');
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = msg;
    container.appendChild(el);
    setTimeout(() => el.remove(), 3000);
}

// ── Star rendering ─────────────────────────────────────────────────────────
function renderStars(rating, interactive = false, containerId = null) {
    const full = Math.floor(rating || 0);
    const hasHalf = (rating || 0) - full >= 0.25;
    const el = document.createElement('span');
    el.className = `stars${interactive ? ' stars-interactive' : ''}`;
    if (containerId) el.id = containerId;

    for (let i = 1; i <= 5; i++) {
        const star = document.createElement('span');
        star.className = 'star';
        star.textContent = i <= full ? '★' : (i === full + 1 && hasHalf ? '★' : '☆');
        if (i <= full) star.classList.add('filled');
        else if (i === full + 1 && hasHalf) { star.classList.add('filled'); star.style.opacity = '0.5'; }
        if (interactive) {
            star.dataset.value = i;
            star.addEventListener('click', () => {
                const ratingVal = parseInt(star.dataset.value);
                const el2 = star.closest('.stars');
                el2.querySelectorAll('.star').forEach((s, idx) => {
                    s.textContent = idx < ratingVal ? '★' : '☆';
                    s.classList.toggle('filled', idx < ratingVal);
                });
                el2.dataset.rating = ratingVal;
            });
            star.addEventListener('mouseenter', () => {
                const val = parseInt(star.dataset.value);
                star.closest('.stars').querySelectorAll('.star').forEach((s, idx) => {
                    s.textContent = idx < val ? '★' : '☆';
                    s.classList.toggle('filled', idx < val);
                });
            });
            star.addEventListener('mouseleave', () => {
                const val = parseInt(star.closest('.stars').dataset.rating || 0);
                star.closest('.stars').querySelectorAll('.star').forEach((s, idx) => {
                    s.textContent = idx < val ? '★' : '☆';
                    s.classList.toggle('filled', idx < val);
                });
            });
        }
        el.appendChild(star);
    }
    if (!interactive) {
        const label = document.createElement('span');
        label.style.marginLeft = '6px';
        label.style.fontSize = '0.8rem';
        label.style.color = '#6b7280';
        label.textContent = rating ? rating.toFixed(1) : '—';
        el.appendChild(label);
    } else {
        el.dataset.rating = '0';
    }
    return el;
}

// ── Card creator (shared between recs + browse) ───────────────────────────
function createRestaurantCard(r, showScore) {
    const card = document.createElement('div');
    card.className = 'restaurant-card';
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-label', `${r.name}, ${r.cuisine_type}, ${r.price_tier}. View details`);
    card._restaurant = r;
    card.dataset.search = [r.name, r.cuisine_type, r.price_tier, ...(r.dietary_tags || [])].join(' ').toLowerCase();

    const scorePct = showScore ? Math.round((r.score || 0) * 100) : null;
    const barClass = scorePct >= 70 ? 'high' : scorePct >= 40 ? 'mid' : 'low';
    const initials = escapeHtml((r.name || '?').trim().charAt(0).toUpperCase());
    const tagsHtml = (r.dietary_tags || []).map((tag) => `<span class="tag diet">${escapeHtml(tag)}</span>`).join('');
    const rating = r.average_rating ? `★ ${r.average_rating.toFixed(1)}` : 'Not rated yet';
    const distance = formatDistance(r);
    card.innerHTML = `
        <div class="media g${gradientIndex(r.cuisine_type)}" aria-hidden="true">
            <span class="media-initial">${initials}</span>
            ${scorePct !== null ? `<span class="match-badge">${scorePct}% Match</span>` : ''}
        </div>
        <div class="card-body">
            <div class="restaurant-name"><span>${escapeHtml(r.name)}</span><span class="price-tier">${escapeHtml(r.price_tier)}</span></div>
            <div class="restaurant-meta"><span class="rating">${rating}</span><span class="restaurant-cuisine">${escapeHtml(r.cuisine_type)}</span></div>
            <div class="restaurant-tags">${tagsHtml}<span class="tag cuisine">${escapeHtml(r.cuisine_type)}</span></div>
            ${distance ? `<span class="distance">📍 ${distance}</span>` : ''}
            ${!showScore && r.description ? `<p class="desc">${escapeHtml(r.description.length > 100 ? `${r.description.slice(0, 100)}…` : r.description)}</p>` : ''}
        </div>
        <div class="restaurant-card-footer">
            ${scorePct !== null ? `<div class="score-bar-container"><span class="score-label">Match</span><div class="score-bar-track"><div class="score-bar-fill ${barClass}" style="width:${scorePct}%"></div></div><span class="score-value">${scorePct}%</span></div>` : `<span class="distance">${escapeHtml(r.price_tier || 'Restaurant')}</span>`}
        </div>
    `;

    const openDetails = () => showRestaurantDetail(r.id);
    card.addEventListener('click', openDetails);
    card.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            openDetails();
        }
    });
    return card;
}

function renderFeaturedRestaurant() {
    const container = $('#featured');
    const restaurant = state.recommendations[0];
    if (!container) return;
    container.innerHTML = '';
    if (!restaurant) {
        container.hidden = true;
        return;
    }

    const scorePct = Math.round((restaurant.score || 0) * 100);
    const initials = escapeHtml((restaurant.name || '?').trim().charAt(0).toUpperCase());
    const rating = restaurant.average_rating ? `★ ${restaurant.average_rating.toFixed(1)}` : 'Not rated yet';
    const distance = formatDistance(restaurant);
    const hero = document.createElement('article');
    hero.className = 'hero-card';
    hero.innerHTML = `
        <div class="media g${gradientIndex(restaurant.cuisine_type)}" aria-hidden="true">
            <span class="media-initial">${initials}</span><span class="match-badge">${scorePct}% Flavor Match</span>
        </div>
        <div class="hero-body">
            <div class="hero-top"><div><h3 class="hero-title">${escapeHtml(restaurant.name)}</h3><div class="restaurant-meta"><span class="rating">${rating}</span><span>${escapeHtml(restaurant.cuisine_type)}</span><span>${escapeHtml(restaurant.price_tier)}</span></div></div><div class="hero-pct">${scorePct}%<small>Match</small></div></div>
            ${restaurant.description ? `<p class="why">${escapeHtml(restaurant.description)}</p>` : ''}
            ${distance ? `<span class="distance">📍 ${distance}</span>` : ''}
            <div class="hero-actions"><button type="button" class="btn btn-primary">View details</button></div>
        </div>`;
    hero.querySelector('button').addEventListener('click', () => showRestaurantDetail(restaurant.id));
    container.appendChild(hero);
    container.hidden = false;
}

function renderQuickFilters() {
    const container = $('#quick-filters');
    if (!container) return;
    container.innerHTML = '';
    QUICK_FILTERS.forEach(({ id, label }) => {
        const chip = document.createElement('button');
        chip.type = 'button';
        chip.className = 'chip quick-filter';
        chip.textContent = label;
        chip.setAttribute('aria-pressed', String(state.quickFilters.has(id)));
        chip.classList.toggle('selected', state.quickFilters.has(id));
        chip.addEventListener('click', () => {
            if (state.quickFilters.has(id)) state.quickFilters.delete(id);
            else state.quickFilters.add(id);
            chip.classList.toggle('selected', state.quickFilters.has(id));
            chip.setAttribute('aria-pressed', String(state.quickFilters.has(id)));
            applyRestaurantFilters();
        });
        container.appendChild(chip);
    });
}

function applyRestaurantFilters() {
    const query = state.searchQuery.trim().toLowerCase();
    const topMatch = state.recommendations[0];
    const showFeatured = !!topMatch && !query && state.quickFilters.size === 0;
    const featured = $('#featured');
    if (featured) featured.hidden = !showFeatured;

    const recContainer = $('#recs-content');
    const recCards = [...(recContainer?.querySelectorAll('.restaurant-card') || [])];
    let recVisible = 0;
    recCards.forEach((card) => {
        const restaurant = card._restaurant;
        const queryMatch = !query || card.dataset.search.includes(query);
        const quickMatch = [...state.quickFilters].every((id) => matchesQuickFilter(id, restaurant));
        const isFeaturedCard = showFeatured && topMatch && String(restaurant.id) === String(topMatch.id);
        card.hidden = !(queryMatch && quickMatch) || isFeaturedCard;
        if (!card.hidden) recVisible += 1;
    });
    toggleFilterEmptyState(recContainer, recCards.length > 0 && recVisible === 0 && !showFeatured, 'No picks match those filters. Try changing your search or selections.');

    const browseContainer = $('#browse-content');
    const browseCards = [...(browseContainer?.querySelectorAll('.restaurant-card') || [])];
    let browseVisible = 0;
    browseCards.forEach((card) => {
        card.hidden = !!query && !card.dataset.search.includes(query);
        if (!card.hidden) browseVisible += 1;
    });
    toggleFilterEmptyState(browseContainer, browseCards.length > 0 && !!query && browseVisible === 0, 'No restaurants match that search. Try another name, cuisine, or tag.');
}

function toggleFilterEmptyState(container, shouldShow, message) {
    if (!container) return;
    let empty = container.querySelector('.filter-empty');
    if (!shouldShow) {
        if (empty) empty.remove();
        return;
    }
    if (!empty) {
        empty = document.createElement('div');
        empty.className = 'empty-state filter-empty';
        empty.innerHTML = `<div class="empty-icon" aria-hidden="true">⌕</div><h3>No matches</h3><p>${escapeHtml(message)}</p>`;
        container.appendChild(empty);
    }
}

// ── Load users ─────────────────────────────────────────────────────────────
async function loadUsers() {
    try {
        state.users = await api('/users');
        const sel = $('#user-select');
        sel.innerHTML = '<option value="">— Select a user —</option>' +
            state.users.map(u => `<option value="${u.id}">${escapeHtml(u.name)}</option>`).join('');
        if (state.users.length > 0) {
            sel.value = state.users[0].id;
            await selectUser(state.users[0].id);
        }
    } catch (e) {
        toast('Failed to load users: ' + e.message, 'error');
    }
}

// ── Select user ────────────────────────────────────────────────────────────
async function selectUser(userId) {
    state.currentUserId = userId;
    state.currentUser = state.users.find(u => u.id === userId);
    if (!state.currentUser) return;

    state.quickFilters.clear();
    state.searchQuery = '';
    const searchInput = $('#search-input');
    if (searchInput) searchInput.value = '';
    renderQuickFilters();
    if ($('#featured')) $('#featured').hidden = true;

    const loc = $('#user-location');
    if (state.currentUser.latitude != null && state.currentUser.longitude != null) {
        const placeName = $('meta[name="location-label"]')?.content.trim() || 'Current location';
        loc.textContent = `📍 ${placeName}`;
        loc.setAttribute('aria-label', `Location: ${placeName}`);
        loc.title = `Location: ${placeName}`;
    } else {
        loc.textContent = '📍 Location not set';
        loc.setAttribute('aria-label', 'Location not set');
        loc.removeAttribute('title');
    }

    // Reset pagination on user change
    resetRecsPagination();
    resetBrowsePagination();

    await Promise.all([
        loadPreferences(userId),
        loadRecommendations(),
        loadAllRestaurants(),
    ]);
}

// ── Pagination helpers ─────────────────────────────────────────────────────
const RECS_PAGE_SIZE = 10;
const BROWSE_PAGE_SIZE = 12;

function resetRecsPagination() {
    state.recommendations = [];
    state.recsOffset = 0;
    state.recsHasMore = true;
    state.isLoadingRecs = false;
}

function resetBrowsePagination() {
    state.browseRestaurants = [];
    state.browseOffset = 0;
    state.browseHasMore = true;
    state.browseTotal = 0;
    state.isLoadingBrowse = false;
}

// ── Load preferences ───────────────────────────────────────────────────────
async function loadPreferences(userId) {
    try {
        state.prefs = await api(`/users/${userId}/preferences`);
        renderPreferences();
    } catch (e) {
        toast('Failed to load preferences: ' + e.message, 'error');
    }
}

// ── Render preferences ─────────────────────────────────────────────────────
function renderPreferences() {
    const container = $('#preferences-content');
    container.innerHTML = '';

    const sections = [
        { key: 'preferred_cuisines', label: 'Preferred Cuisines', cls: 'cuisine', options: [
            'Italian','Mexican','Japanese','Chinese','Indian','Thai','French',
            'American','Greek','Korean','Vietnamese','Middle Eastern','Spanish','Brazilian','Caribbean'
        ]},
        { key: 'preferred_price_tiers', label: 'Price Range', cls: 'price', options: ['$','$$','$$$','$$$$'] },
        { key: 'dietary_restrictions', label: 'Dietary Preferences', cls: 'diet', options: [
            'vegetarian','vegan','gluten-free','dairy-free','keto','halal','kosher','nut-free'
        ]},
    ];

    sections.forEach(section => {
        const group = document.createElement('div');
        group.className = 'form-group';
        group.setAttribute('role', 'group');
        group.setAttribute('aria-label', section.label);
        group.innerHTML = `<span class="group-label">${escapeHtml(section.label)}</span>`;
        const chipGroup = document.createElement('div');
        chipGroup.className = 'chip-group';

        section.options.forEach(opt => {
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = 'chip';
            if (state.prefs[section.key]?.includes(opt)) chip.classList.add('selected');
            chip.setAttribute('aria-pressed', String(state.prefs[section.key]?.includes(opt) || false));
            chip.textContent = opt;
            chip.addEventListener('click', () => {
                const selected = chip.classList.toggle('selected');
                chip.setAttribute('aria-pressed', String(selected));
                markPrefsDirty();
            });
            chipGroup.appendChild(chip);
        });

        group.appendChild(chipGroup);
        container.appendChild(group);
    });

    const saveBtn = document.createElement('button');
    saveBtn.className = 'btn btn-primary';
    saveBtn.id = 'save-prefs-btn';
    saveBtn.textContent = 'Save preferences';
    saveBtn.disabled = true;
    saveBtn.addEventListener('click', savePreferences);
    const saveRow = document.createElement('div');
    saveRow.className = 'save-row';
    saveRow.appendChild(saveBtn);
    const status = document.createElement('span');
    status.className = 'save-hint';
    status.id = 'preferences-status';
    status.setAttribute('role', 'status');
    status.textContent = 'No changes yet';
    saveRow.appendChild(status);
    container.appendChild(saveRow);
}

let _prefsDirty = false;
function markPrefsDirty() {
    _prefsDirty = true;
    const btn = $('#save-prefs-btn');
    if (btn) btn.disabled = false;
    const status = $('#preferences-status');
    if (status) status.textContent = 'Unsaved changes';
}

async function savePreferences() {
    const btn = $('#save-prefs-btn');
    btn.disabled = true;
    btn.textContent = '⏳ Saving...';

    const groups = $('#preferences-content').querySelectorAll('.form-group');
    const payload = { preferred_cuisines: [], preferred_price_tiers: [], dietary_restrictions: [] };

    const fields = ['preferred_cuisines', 'preferred_price_tiers', 'dietary_restrictions'];
    groups.forEach((group, idx) => {
        group.querySelectorAll('.chip.selected').forEach(chip => {
            payload[fields[idx]].push(chip.textContent);
        });
    });

    try {
        await api(`/users/${state.currentUserId}/preferences`, {
            method: 'POST',
            body: JSON.stringify(payload),
        });
        state.prefs = payload;
        toast('Preferences saved!');
        _prefsDirty = false;
        renderQuickFilters();
        const status = $('#preferences-status');
        if (status) status.textContent = 'Saved';
        resetRecsPagination();
        await loadRecommendations();
        switchTab('recommendations');
    } catch (e) {
        toast('Failed to save: ' + e.message, 'error');
        btn.disabled = false;
        const status = $('#preferences-status');
        if (status) status.textContent = 'Could not save changes';
    }
    btn.textContent = 'Save preferences';
}

// ── Load recommendations (paginated) ───────────────────────────────────────
async function loadRecommendations(append = false) {
    if (state.isLoadingRecs) return;
    if (append && !state.recsHasMore) return;
    state.isLoadingRecs = true;

    const container = $('#recs-content');
    const grid = container.querySelector('.restaurant-grid');

    // Show loading on first load
    if (!append) {
        if ($('#featured')) $('#featured').hidden = true;
        container.innerHTML = '<div class="loading"><div class="spinner"></div><span>Crunching data...</span></div>';
    } else {
        showLoadMore('recs');
    }

    try {
        const u = state.currentUser;
        const lat = u?.latitude || 40.758;
        const lon = u?.longitude || -73.985;

        const data = await api(`/recommendations/${state.currentUserId}?lat=${lat}&lon=${lon}&limit=${RECS_PAGE_SIZE}&offset=${state.recsOffset}`);

        if (!append) {
            state.recommendations = data;
            container.innerHTML = '';
            if (data.length === 0) {
                if ($('#featured')) $('#featured').hidden = true;
                container.innerHTML = '<div class="empty-state"><div class="empty-icon">🍽️</div><h3>No recommendations found</h3><p>Try adjusting your preferences or location.</p></div>';
                state.recsHasMore = false;
                state.isLoadingRecs = false;
                return;
            }
            const newGrid = document.createElement('div');
            newGrid.className = 'restaurant-grid';
            newGrid.id = 'recs-grid';
            container.appendChild(newGrid);
            data.forEach(r => newGrid.appendChild(createRestaurantCard(r, true)));
        } else {
            state.recommendations = state.recommendations.concat(data);
            data.forEach(r => grid.appendChild(createRestaurantCard(r, true)));
        }

        state.recsHasMore = data.length >= RECS_PAGE_SIZE;
        state.recsOffset += data.length;

        renderFeaturedRestaurant();
        applyRestaurantFilters();
        ensureSentinel('recs');
    } catch (e) {
        if (!append) {
            if ($('#featured')) $('#featured').hidden = true;
            container.innerHTML = `<div class="empty-state"><div class="empty-icon">😕</div><h3>No recommendations</h3><p>${e.message}</p></div>`;
        } else {
            toast('Failed to load more: ' + e.message, 'error');
        }
    }
    state.isLoadingRecs = false;
    hideLoadMore('recs');
}

// ── Load all restaurants (paginated) ────────────────────────────────────────
async function loadAllRestaurants(append = false) {
    if (state.isLoadingBrowse) return;
    if (append && !state.browseHasMore) return;
    state.isLoadingBrowse = true;

    const container = $('#browse-content');
    const grid = container.querySelector('.restaurant-grid');

    if (!append) {
        container.innerHTML = '<div class="loading"><div class="spinner"></div><span>Loading restaurants...</span></div>';
    } else {
        showLoadMore('browse');
    }

    try {
        const result = await api(`/restaurants?offset=${state.browseOffset}&limit=${BROWSE_PAGE_SIZE}`);
        const data = result.restaurants;
        state.browseTotal = result.total;
        state.browseHasMore = result.has_more;

        if (!append) {
            state.browseRestaurants = data;
            container.innerHTML = '';
            if (data.length === 0) {
                container.innerHTML = '<div class="empty-state"><div class="empty-icon">🏪</div><h3>No restaurants</h3></div>';
                state.isLoadingBrowse = false;
                return;
            }
            const newGrid = document.createElement('div');
            newGrid.className = 'restaurant-grid';
            newGrid.id = 'browse-grid';
            container.appendChild(newGrid);
            data.forEach(r => newGrid.appendChild(createRestaurantCard(r, false)));
            // Show total count
            const header = $('#browse-section .section-header p');
            if (header) header.textContent = `Showing ${data.length} of ${state.browseTotal} restaurants.`;
        } else {
            state.browseRestaurants = state.browseRestaurants.concat(data);
            data.forEach(r => grid.appendChild(createRestaurantCard(r, false)));
            const header = $('#browse-section .section-header p');
            if (header) header.textContent = `Showing ${state.browseRestaurants.length} of ${state.browseTotal} restaurants.`;
        }

        state.browseOffset += data.length;
        applyRestaurantFilters();
        ensureSentinel('browse');
    } catch (e) {
        if (!append) {
            container.innerHTML = `<div class="empty-state"><div class="empty-icon">😕</div><h3>Failed to load</h3><p>${e.message}</p></div>`;
        } else {
            toast('Failed to load more: ' + e.message, 'error');
        }
    }
    state.isLoadingBrowse = false;
    hideLoadMore('browse');
}

// ── Infinite scroll sentinel management ────────────────────────────────────
function ensureSentinel(type) {
    const gridId = type === 'recs' ? 'recs-grid' : 'browse-grid';
    const hasMore = type === 'recs' ? state.recsHasMore : state.browseHasMore;
    const container = type === 'recs' ? $('#recs-content') : $('#browse-content');
    const grid = container.querySelector('.restaurant-grid');

    // Remove old sentinel
    const old = container.querySelector('.infinite-scroll-sentinel');
    if (old) old.remove();

    if (!hasMore || !grid) {
        // Show "all loaded" message if we've loaded items
        if (grid && !hasMore) {
            const end = document.createElement('div');
            end.className = 'scroll-end';
            const count = type === 'recs' ? state.recommendations.length : state.browseRestaurants.length;
            if (count > 0) {
                end.innerHTML = `<span style="color:#6b7280;">🎉 All ${count} items loaded</span>`;
                container.appendChild(end);
            }
        }
        return;
    }

    const sentinel = document.createElement('div');
    sentinel.className = 'infinite-scroll-sentinel';
    sentinel.dataset.type = type;
    container.appendChild(sentinel);
    observeSentinel(sentinel, type);
}

let _io = null;
function observeSentinel(el, type) {
    if (_io) _io.disconnect();
    _io = new IntersectionObserver((entries) => {
        entries.forEach(entry => {
            if (!entry.isIntersecting) return;
            const t = entry.target.dataset.type;
            if (t === 'recs') {
                loadRecommendations(true);
            } else if (t === 'browse') {
                loadAllRestaurants(true);
            }
        });
    }, { rootMargin: '200px' });
    _io.observe(el);
}

// ── Load more indicator ────────────────────────────────────────────────────
function showLoadMore(type) {
    const container = type === 'recs' ? $('#recs-content') : $('#browse-content');
    // Show inline loading at bottom
    const existing = container.querySelector('.load-more-indicator');
    if (!existing) {
        const el = document.createElement('div');
        el.className = 'load-more-indicator';
        el.innerHTML = '<div class="spinner" style="width:20px;height:20px;border-width:2px;"></div><span style="font-size:0.85rem;">Loading more…</span>';
        container.appendChild(el);
    }
}

function hideLoadMore(type) {
    const container = type === 'recs' ? $('#recs-content') : $('#browse-content');
    const el = container.querySelector('.load-more-indicator');
    if (el) el.remove();
}

// ── Restaurant detail modal ────────────────────────────────────────────────
async function showRestaurantDetail(restaurantId) {
    try {
        const r = await api(`/restaurants/${restaurantId}`);
        const overlay = $('#modal-overlay');
        const body = $('#modal-body');
        const title = $('#modal-title');

        title.textContent = r.name;

        const starsEl = renderStars(r.average_rating || 0);
        const interactiveStars = renderStars(0, true, 'modal-stars');

        body.innerHTML = `
            <p>${escapeHtml(r.description || 'No description available.')}</p>
            <div class="modal-detail-row">
                <span class="modal-detail-label">Cuisine</span>
                <span class="modal-detail-value">${escapeHtml(r.cuisine_type)}</span>
            </div>
            <div class="modal-detail-row">
                <span class="modal-detail-label">Price Tier</span>
                <span class="modal-detail-value">${escapeHtml(r.price_tier)}</span>
            </div>
            <div class="modal-detail-row">
                <span class="modal-detail-label">Dietary Tags</span>
                <span class="modal-detail-value">${escapeHtml((r.dietary_tags || []).join(', ') || 'None')}</span>
            </div>
            <div class="modal-detail-row">
                <span class="modal-detail-label">Location</span>
                <span class="modal-detail-value">${r.latitude.toFixed(4)}, ${r.longitude.toFixed(4)}</span>
            </div>
            <div class="modal-detail-row">
                <span class="modal-detail-label">Average Rating</span>
                <span class="modal-detail-value"></span>
            </div>
            <div class="rating-section">
                <h3>⭐ Rate this restaurant</h3>
                <div id="modal-rating-stars"></div>
                <button class="btn btn-success" id="submit-rating-btn" style="margin-top:12px;">
                    ✅ Submit Rating
                </button>
            </div>
        `;

        const avgRow = body.querySelector('.modal-detail-row:nth-child(5) .modal-detail-value');
        avgRow.innerHTML = '';
        avgRow.appendChild(starsEl);

        const ratingContainer = body.querySelector('#modal-rating-stars');
        ratingContainer.appendChild(interactiveStars);

        body.querySelector('#submit-rating-btn').addEventListener('click', async () => {
            const rating = parseInt(interactiveStars.dataset.rating);
            if (!rating) { toast('Please select a rating', 'error'); return; }
            try {
                await api('/ratings', {
                    method: 'POST',
                    body: JSON.stringify({ user_id: state.currentUserId, restaurant_id: restaurantId, rating }),
                });
                toast('Rating submitted! 🎉');
                overlay.classList.remove('active');
                overlay.setAttribute('aria-hidden', 'true');
                resetRecsPagination();
                await loadRecommendations();
            } catch (e) {
                toast('Failed to submit: ' + e.message, 'error');
            }
        });

        overlay.classList.add('active');
        overlay.setAttribute('aria-hidden', 'false');
        $('#modal-close').focus();
    } catch (e) {
        toast('Failed to load restaurant: ' + e.message, 'error');
    }
}

// ── Map View ──────────────────────────────────────────────────────────────

const MARKER_COLORS = {
    high: '#059669',
    mid: '#d97706',
    low: '#dc2626',
};

function scoreColor(score) {
    const pct = Math.round((score || 0) * 100);
    if (pct >= 70) return MARKER_COLORS.high;
    if (pct >= 40) return MARKER_COLORS.mid;
    return MARKER_COLORS.low;
}

function createMarkerIcon(color, isUser = false) {
    const size = isUser ? 18 : 14;
    const border = isUser ? 4 : 3;
    return L.divIcon({
        className: '',
        html: `<div style="
            width:${size}px;height:${size}px;
            background:${color};
            border:${border}px solid white;
            border-radius:50%;
            box-shadow:0 2px 6px rgba(0,0,0,0.3);
            ${isUser ? 'outline:3px solid rgba(59,130,246,0.3);' : ''}
        "></div>`,
        iconSize: [size + border * 2, size + border * 2],
        iconAnchor: [(size + border * 2) / 2, (size + border * 2) / 2],
    });
}

function initMap() {
    if (_map) return;
    const u = state.currentUser || { latitude: 40.758, longitude: -73.9855 };
    _map = L.map('map-container', {
        center: [u.latitude, u.longitude],
        zoom: 13,
        zoomControl: true,
        attributionControl: true,
    });

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxZoom: 19,
        attribution: '&copy; <a href="https://openstreetmap.org/copyright">OpenStreetMap</a>',
    }).addTo(_map);

    state.mapInitialized = true;
}

function clearMapMarkers() {
    if (_userMarker) {
        _map.removeLayer(_userMarker);
        _userMarker = null;
    }
    _restaurantMarkers.forEach(m => _map.removeLayer(m));
    _restaurantMarkers = [];
}

function addUserMarker() {
    const u = state.currentUser;
    if (!u || !u.latitude || !u.longitude) return;
    _userMarker = L.marker([u.latitude, u.longitude], {
        icon: createMarkerIcon('#3b82f6', true),
        zIndexOffset: 1000,
    }).addTo(_map);
    _userMarker.bindTooltip('You are here', { direction: 'top', offset: [0, -10] });
}

function buildPopupHtml(r, showScore) {
    const scorePct = showScore && r.score != null ? Math.round(r.score * 100) : null;
    const tags = (r.dietary_tags || []).slice(0, 3).join(', ');
    return `
        <div class="map-restaurant-popup-content">
            <h3>${r.name}</h3>
            <div class="popup-cuisine">🍳 ${r.cuisine_type} · ${r.price_tier}</div>
            <div class="popup-row"><span>Rating</span><strong>★ ${r.average_rating ? r.average_rating.toFixed(1) : '—'}</strong></div>
            ${scorePct !== null ? `<div class="popup-row"><span>Score</span><strong>${scorePct}%</strong></div>` : ''}
            ${tags ? `<div class="popup-row"><span>Tags</span><strong>${tags}</strong></div>` : ''}
            <button class="popup-btn" data-restaurant-id="${r.id}">View Details</button>
        </div>
    `;
}

function addRestaurantMarkers(restaurants, showScore) {
    restaurants.forEach(r => {
        if (!r.latitude || !r.longitude) return;

        let color;
        if (showScore && r.score != null) {
            color = scoreColor(r.score);
        } else if (r.average_rating) {
            color = r.average_rating >= 4 ? MARKER_COLORS.high
                : r.average_rating >= 3 ? MARKER_COLORS.mid
                : MARKER_COLORS.low;
        } else {
            color = MARKER_COLORS.low;
        }

        const marker = L.marker([r.latitude, r.longitude], {
            icon: createMarkerIcon(color),
        }).addTo(_map);

        const popupHtml = buildPopupHtml(r, showScore);
        marker.bindPopup(popupHtml, {
            className: 'map-restaurant-popup',
            maxWidth: 280,
        });

        marker.on('popupopen', () => {
            // Defer attaching the click handler until popup is in DOM
            setTimeout(() => {
                const btn = document.querySelector('.popup-btn[data-restaurant-id="' + r.id + '"]');
                if (btn) {
                    btn.addEventListener('click', () => showRestaurantDetail(r.id));
                }
            }, 50);
        });

        _restaurantMarkers.push(marker);
    });
}

function fitMapBounds() {
    const allMarkers = [];
    if (_userMarker) allMarkers.push(_userMarker);
    allMarkers.push(..._restaurantMarkers);
    if (allMarkers.length > 1) {
        const group = L.featureGroup(allMarkers);
        _map.fitBounds(group.getBounds().pad(0.15));
    } else if (allMarkers.length === 1) {
        _map.setView(allMarkers[0].getLatLng(), 14);
    }
}

function updateMapMarkers() {
    if (!_map) initMap();
    if (!_map) return;

    clearMapMarkers();
    addUserMarker();

    const showRecs = state.mapMode === 'recs';
    const data = showRecs ? state.recommendations : state.browseRestaurants;

    addRestaurantMarkers(data, showRecs);
    fitMapBounds();
}

function moveSidebarPill(pill, item) {
    const nav = $('.sidebar-nav');
    if (!pill || !item || !nav) return;
    const navRect = nav.getBoundingClientRect();
    const itemRect = item.getBoundingClientRect();
    pill.style.width = `${itemRect.width}px`;
    pill.style.height = `${itemRect.height}px`;
    pill.style.transform = `translate3d(${itemRect.left - navRect.left}px, ${itemRect.top - navRect.top}px, 0)`;
}

function updateSidebarActivePill() {
    moveSidebarPill($('.sidebar-active-pill'), $('.sidebar-nav .nav-item.active'));
}

// ── Tab switching ──────────────────────────────────────────────────────────
function switchTab(tab) {
    state.activeTab = tab;
    $$('.section').forEach(s => s.classList.remove('active'));
    $$('.nav-item').forEach(n => n.classList.remove('active'));

    const sectionMap = {
        recommendations: 'recs-section',
        map: 'map-section',
        preferences: 'prefs-section',
        browse: 'browse-section',
        about: 'about-section',
    };
    const navMap = {
        recommendations: 'nav-recs',
        map: 'nav-map',
        preferences: 'nav-prefs',
        browse: 'nav-browse',
        about: 'nav-about',
    };

    const section = $(`#${sectionMap[tab]}`);
    const navItem = $(`#${navMap[tab]}`);
    if (section) section.classList.add('active');
    if (navItem) navItem.classList.add('active');
    $$('.nav-item').forEach(item => {
        if (item === navItem) item.setAttribute('aria-current', 'page');
        else item.removeAttribute('aria-current');
    });
    requestAnimationFrame(updateSidebarActivePill);

    if (tab === 'browse' && state.browseRestaurants.length === 0) {
        loadAllRestaurants();
    }

    if (tab === 'map') {
        // Need to wait for the section to be visible, then init map
        setTimeout(() => {
            if (!state.mapInitialized) initMap();
            if (_map) {
                _map.invalidateSize();
                updateMapMarkers();
            }
        }, 100);
    }
}

function effectiveTheme() {
    return document.documentElement.getAttribute('data-theme') ||
        (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
}

function updateThemeToggle() {
    const button = $('#theme-toggle');
    if (!button) return;
    const dark = effectiveTheme() === 'dark';
    button.setAttribute('aria-label', `Switch to ${dark ? 'light' : 'dark'} mode`);
    button.querySelector('.dot-btn-label').textContent = dark ? 'Light' : 'Dark';
}

function toggleTheme() {
    const nextTheme = effectiveTheme() === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', nextTheme);
    try { localStorage.setItem('fm-theme', nextTheme); } catch (error) {}
    updateThemeToggle();
}

// ── Init ───────────────────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', async () => {
    const sidebar = $('#app-sidebar');
    const sidebarToggle = $('#sidebar-toggle');
    const sidebarCloseButton = $('#sidebar-close');
    const sidebarOpenButton = $('#sidebar-open');
    const sidebarBackdrop = $('#sidebar-backdrop');
    const mainContent = $('.main-content');
    const mobileViewport = window.matchMedia('(max-width: 767px)');

    function setSidebarCollapsed(collapsed, persist = true) {
        sidebar.classList.toggle('is-collapsed', collapsed);
        sidebarToggle.setAttribute('aria-expanded', String(!collapsed));
        const label = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
        sidebarToggle.setAttribute('aria-label', label);
        sidebarToggle.title = label;
        if (persist) {
            try { localStorage.setItem('fm-sidebar-collapsed', String(collapsed)); } catch (error) {}
        }
        requestAnimationFrame(updateSidebarActivePill);
    }

    function setMobileDrawerOpen(open, returnFocus = false, focusFirst = true) {
        if (!mobileViewport.matches) return;
        sidebar.classList.toggle('is-mobile-open', open);
        sidebar.classList.remove('is-dragging');
        sidebar.style.removeProperty('transform');
        sidebarBackdrop.style.removeProperty('opacity');
        sidebarBackdrop.hidden = !open;
        sidebar.setAttribute('aria-hidden', String(!open));
        sidebar.inert = !open;
        mainContent.inert = open;
        sidebarOpenButton.setAttribute('aria-expanded', String(open));
        const label = open ? 'Close navigation menu' : 'Open navigation menu';
        sidebarOpenButton.setAttribute('aria-label', label);
        sidebarOpenButton.title = label;
        document.body.classList.toggle('sidebar-drawer-open', open);
        if (open && focusFirst) {
            requestAnimationFrame(() => $('.sidebar-nav .nav-item.active')?.focus({ preventScroll: true }));
        } else if (!open && returnFocus) {
            sidebarOpenButton.focus({ preventScroll: true });
        }
        requestAnimationFrame(updateSidebarActivePill);
    }

    function syncSidebarViewport() {
        sidebar.classList.remove('is-dragging');
        sidebar.style.removeProperty('transform');
        sidebarBackdrop.style.removeProperty('opacity');
        if (mobileViewport.matches) {
            const open = sidebar.classList.contains('is-mobile-open');
            sidebar.setAttribute('aria-hidden', String(!open));
            sidebar.inert = !open;
            mainContent.inert = open;
            sidebarBackdrop.hidden = !open;
            sidebarOpenButton.setAttribute('aria-expanded', String(open));
            const label = open ? 'Close navigation menu' : 'Open navigation menu';
            sidebarOpenButton.setAttribute('aria-label', label);
            sidebarOpenButton.title = label;
            document.body.classList.toggle('sidebar-drawer-open', open);
        } else {
            sidebar.classList.remove('is-mobile-open');
            sidebar.removeAttribute('aria-hidden');
            sidebar.inert = false;
            mainContent.inert = false;
            sidebarBackdrop.hidden = true;
            sidebarOpenButton.setAttribute('aria-expanded', 'false');
            sidebarOpenButton.setAttribute('aria-label', 'Open navigation menu');
            sidebarOpenButton.title = 'Open navigation menu';
            document.body.classList.remove('sidebar-drawer-open');
        }
        requestAnimationFrame(updateSidebarActivePill);
    }

    try {
        setSidebarCollapsed(localStorage.getItem('fm-sidebar-collapsed') === 'true', false);
    } catch (error) {
        setSidebarCollapsed(false, false);
    }
    syncSidebarViewport();
    mobileViewport.addEventListener('change', syncSidebarViewport);
    sidebarToggle.addEventListener('click', () => {
        if (mobileViewport.matches) setMobileDrawerOpen(false, true);
        else setSidebarCollapsed(!sidebar.classList.contains('is-collapsed'));
    });
    sidebarCloseButton.addEventListener('click', () => setMobileDrawerOpen(false, true));
    sidebarOpenButton.addEventListener('click', () => setMobileDrawerOpen(true));
    sidebarBackdrop.addEventListener('click', () => setMobileDrawerOpen(false, true));

    const sidebarNav = $('.sidebar-nav');
    const hoverPill = $('.sidebar-hover-pill');
    const showHoverPill = item => {
        moveSidebarPill(hoverPill, item);
        hoverPill.classList.add('is-visible');
    };
    $$('.sidebar-nav .nav-item').forEach(item => {
        item.addEventListener('pointerenter', () => showHoverPill(item));
        item.addEventListener('focus', () => showHoverPill(item));
    });
    sidebarNav.addEventListener('pointerleave', () => hoverPill.classList.remove('is-visible'));
    sidebarNav.addEventListener('scroll', updateSidebarActivePill, { passive: true });
    sidebarNav.addEventListener('focusout', event => {
        if (!sidebarNav.contains(event.relatedTarget)) hoverPill.classList.remove('is-visible');
    });
    window.addEventListener('resize', updateSidebarActivePill);
    sidebar.addEventListener('transitionend', event => {
        if (event.target === sidebar && ['width', 'flex-basis', 'transform'].includes(event.propertyName)) updateSidebarActivePill();
    });
    requestAnimationFrame(updateSidebarActivePill);

    let drawerGesture = null;
    document.addEventListener('touchstart', event => {
        if (!mobileViewport.matches || !event.touches.length) return;
        const touch = event.touches[0];
        const isOpen = sidebar.classList.contains('is-mobile-open');
        const beganInside = sidebar.contains(event.target);
        if (isOpen && beganInside) {
            drawerGesture = { startX: touch.clientX, startY: touch.clientY, startOffset: 0, width: sidebar.getBoundingClientRect().width, beganInside: true };
            sidebar.classList.add('is-dragging');
        } else if (!isOpen && touch.clientX <= 24) {
            const width = sidebar.getBoundingClientRect().width;
            drawerGesture = { startX: touch.clientX, startY: touch.clientY, startOffset: -width, width, beganInside: false };
            sidebar.classList.add('is-dragging');
            sidebarBackdrop.hidden = false;
            sidebarBackdrop.style.opacity = '0';
        }
    }, { passive: true });

    document.addEventListener('touchmove', event => {
        if (!drawerGesture || !event.touches.length) return;
        const touch = event.touches[0];
        const deltaX = touch.clientX - drawerGesture.startX;
        const deltaY = touch.clientY - drawerGesture.startY;
        if (Math.abs(deltaX) <= Math.abs(deltaY)) return;
        event.preventDefault();
        const offset = Math.max(-drawerGesture.width, Math.min(0, drawerGesture.startOffset + deltaX));
        const progress = 1 + offset / drawerGesture.width;
        sidebar.style.transform = `translate3d(${offset}px,0,0)`;
        sidebarBackdrop.hidden = false;
        sidebarBackdrop.style.opacity = String(progress);
    }, { passive: false });

    function finishDrawerGesture(event) {
        if (!drawerGesture) return;
        const touch = event.changedTouches?.[0];
        const deltaX = touch ? touch.clientX - drawerGesture.startX : 0;
        const offset = Math.max(-drawerGesture.width, Math.min(0, drawerGesture.startOffset + deltaX));
        const open = offset > -drawerGesture.width / 2;
        const beganInside = drawerGesture.beganInside;
        drawerGesture = null;
        setMobileDrawerOpen(open, !open && beganInside, false);
    }
    document.addEventListener('touchend', finishDrawerGesture, { passive: true });
    document.addEventListener('touchcancel', finishDrawerGesture, { passive: true });

    renderQuickFilters();
    updateThemeToggle();

    $$('.nav-item').forEach(item => {
        item.addEventListener('click', () => {
            switchTab(item.dataset.tab);
            if (mobileViewport.matches) setMobileDrawerOpen(false, true);
        });
    });

    $('#user-select').addEventListener('change', async (e) => {
        if (e.target.value) await selectUser(parseInt(e.target.value));
    });

    $('#search-input').addEventListener('input', (event) => {
        state.searchQuery = event.target.value;
        applyRestaurantFilters();
    });
    $('#filter-btn').addEventListener('click', () => switchTab('preferences'));
    $('#view-map-link').addEventListener('click', () => switchTab('map'));
    $('#theme-toggle').addEventListener('click', toggleTheme);
    $('#cta-match').addEventListener('click', () => {
        switchTab('recommendations');
        if (mobileViewport.matches) setMobileDrawerOpen(false, true);
        if (state.recommendations.length) showRestaurantDetail(state.recommendations[0].id);
        else toast('Your recommendations are still loading.');
    });

    $('#modal-overlay').addEventListener('click', (e) => {
        if (e.target === e.currentTarget) {
            e.currentTarget.classList.remove('active');
            e.currentTarget.setAttribute('aria-hidden', 'true');
        }
    });
    $('#modal-close').addEventListener('click', () => {
        $('#modal-overlay').classList.remove('active');
        $('#modal-overlay').setAttribute('aria-hidden', 'true');
    });

    // ── Register user modal
    const regOverlay = $('#register-overlay');

    function openRegisterModal() {
        regOverlay.classList.add('active');
        regOverlay.setAttribute('aria-hidden', 'false');
        $('#reg-name').focus();
    }
    function closeRegisterModal() {
        regOverlay.classList.remove('active');
        regOverlay.setAttribute('aria-hidden', 'true');
        $('#register-form').reset();
        $('#btn-register').focus();
    }

    $('#btn-register').addEventListener('click', openRegisterModal);
    $('#register-close').addEventListener('click', closeRegisterModal);
    $('#register-cancel').addEventListener('click', closeRegisterModal);
    regOverlay.addEventListener('click', (e) => {
        if (e.target === e.currentTarget) closeRegisterModal();
    });

    document.addEventListener('keydown', (event) => {
        const shortcutTarget = event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable="true"]');
        if ((event.metaKey || event.ctrlKey) && !event.altKey && event.key.toLowerCase() === 'b' && !shortcutTarget) {
            event.preventDefault();
            if (mobileViewport.matches) setMobileDrawerOpen(!sidebar.classList.contains('is-mobile-open'));
            else setSidebarCollapsed(!sidebar.classList.contains('is-collapsed'));
            return;
        }
        if (event.key !== 'Escape') return;
        if (mobileViewport.matches && sidebar.classList.contains('is-mobile-open')) setMobileDrawerOpen(false, true);
        if (regOverlay.classList.contains('active')) closeRegisterModal();
        if ($('#modal-overlay').classList.contains('active')) {
            $('#modal-overlay').classList.remove('active');
            $('#modal-overlay').setAttribute('aria-hidden', 'true');
        }
    });

    $('#register-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const btn = $('#register-submit');
        btn.disabled = true;
        btn.textContent = '⏳ Creating...';

        const name = $('#reg-name').value.trim();
        const email = $('#reg-email').value.trim();
        const lat = parseFloat($('#reg-lat').value) || null;
        const lon = parseFloat($('#reg-lon').value) || null;

        if (!name || !email) {
            toast('Name and email are required', 'error');
            btn.disabled = false;
            btn.textContent = 'Create profile';
            return;
        }

        try {
            const user = await api('/users', {
                method: 'POST',
                body: JSON.stringify({ name, email, latitude: lat, longitude: lon }),
            });
            toast(`Welcome, ${user.name}! 🎉`);
            closeRegisterModal();
            // Refresh user list
            state.users = await api('/users');
            const sel = $('#user-select');
            sel.innerHTML = '<option value="">— Select a user —</option>' +
                state.users.map(u => `<option value="${u.id}">${escapeHtml(u.name)}</option>`).join('');
            sel.value = user.id;
            await selectUser(user.id);
        } catch (e) {
            toast(e.message, 'error');
        }

        btn.disabled = false;
        btn.textContent = 'Create profile';
    });

    // Map toggle
    $$('.map-toggle').forEach(btn => {
        btn.addEventListener('click', () => {
            $$('.map-toggle').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            state.mapMode = btn.dataset.mapMode;
            if (_map) updateMapMarkers();
        });
    });

    await loadUsers();
});
