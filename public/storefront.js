/**
 * VASTRA LUXURY D2C STOREFRONT CONTROLLER (/clothing-catalog)
 * Live-synced with /api/catalog/products (Admin Inventory Manager),
 * VastraCart Shopping Bag, Patron Auth, Hover Mega-Menus, 5 Collection Carousels,
 * Interactive Size Selectors, Category/Craft/Trend Grids, Reviews & SEO Quick-Filters.
 */
(function () {
  'use strict';

  const DEFAULT_SIZES = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL'];
  const WHATSAPP_PHONE = '919440209898';

  const SILHOUETTES = [
    { name: 'Suit Sets', image: '/src/assets/images/vastra_hero_festive_1795856807350.jpg' },
    { name: 'Kurta Sets', image: '/src/assets/images/vastra_banner_express_1795856809428.jpg' },
    { name: 'Lehenga Sets', image: '/catalog-images/vas-wed-003.jpg' },
    { name: 'Sarees', image: '/src/assets/images/vastra_trend_celeb_1795856811763.jpg' },
    { name: 'Sharara Sets', image: '/catalog-images/vas-hld-001.jpg' },
    { name: 'Co-ord Sets', image: '/src/assets/images/vastra_trend_genz_1795856809376.jpg' },
    { name: 'Footwear', image: '/src/assets/images/vastra_cat_jewellery_1795856810975.jpg' },
    { name: 'Jewellery', image: '/src/assets/images/vastra_cat_jewellery_1795856810975.jpg' }
  ];

  const CRAFTS = [
    { name: 'Handpainted', sub: 'Artisanal floral brushwork on silk organza', image: '/catalog-images/vas-sng-001.jpg' },
    { name: 'Gota Patti', sub: 'Hand-beaten antique gold Jaipur appliqué', image: '/src/assets/images/vastra_trend_celeb_1795856811763.jpg' },
    { name: 'Embroidered', sub: 'Intricate zardozi, dabka & resham work', image: '/catalog-images/vas-wed-005.jpg' },
    { name: 'Handblock Printed', sub: 'Carved teakwood Sanganeri & Bagru prints', image: '/src/assets/images/vastra_craft_handblock_1795856812235.jpg' },
    { name: 'Bandhani', sub: 'Traditional hand-tied silk & mulmul knots', image: '/catalog-images/vas-sng-003.jpg' },
    { name: 'Organza & Chanderi', sub: 'Luminous sheer weaves for festive drape', image: '/src/assets/images/vastra_hero_festive_1795856807350.jpg' }
  ];

  const MEGA_MENU_CONFIG = {
    WOMENSWEAR: {
      kicker: 'Womenswear Edit',
      title: 'Festive Chanderi & Organza',
      image: '/src/assets/images/vastra_hero_festive_1795856807350.jpg',
      filter: { type: 'department', value: 'Womenswear', label: 'Womenswear' },
      silhouettes: ['Suit Sets', 'Kurta Sets', 'Lehenga Sets', 'Sarees', 'Sharara Sets', 'Co-ord Sets'],
      fabrics: ['Chanderi', 'Organza', 'Silk', 'Cotton', 'Mulmul', 'Raw Silk'],
      crafts: ['Handpainted', 'Gota Patti', 'Embroidered', 'Handblock Printed', 'Bandhani', 'Organza & Chanderi']
    },
    MENSWEAR: {
      kicker: 'Men’s Festive Edit',
      title: 'Sherwanis, Kurta Sets & Bundis',
      image: '/catalog-images/vas-wed-005.jpg',
      filter: { type: 'department', value: 'Menswear', label: 'Menswear' },
      silhouettes: ['Suit Sets', 'Kurta Sets', 'Footwear'],
      fabrics: ['Raw Silk', 'Chanderi', 'Silk', 'Cotton', 'Mulmul'],
      crafts: ['Embroidered', 'Handblock Printed', 'Gota Patti', 'Bandhani', 'Handpainted']
    },
    KIDSWEAR: {
      kicker: 'Little Celebrations',
      title: 'Soft Festive Silks & Gota',
      image: '/catalog-images/vas-nmc-001.jpg',
      filter: { type: 'department', value: 'Kidswear', label: 'Kidswear' },
      silhouettes: ['Lehenga Sets', 'Kurta Sets'],
      fabrics: ['Chanderi', 'Silk', 'Cotton'],
      crafts: ['Gota Patti', 'Embroidered']
    },
    FOOTWEAR: {
      kicker: 'Handcrafted Juttis',
      title: 'Cushioned Zari Mojaris',
      image: '/src/assets/images/vastra_cat_jewellery_1795856810975.jpg',
      filter: { type: 'department', value: 'Footwear', label: 'Footwear' },
      silhouettes: ['Footwear'],
      fabrics: ['Raw Silk', 'Silk'],
      crafts: ['Embroidered']
    },
    JEWELLERY: {
      kicker: 'Jaipur Heritage',
      title: 'Kundan Polki & Pearl Drops',
      image: '/src/assets/images/vastra_cat_jewellery_1795856810975.jpg',
      filter: { type: 'department', value: 'Jewellery', label: 'Jewellery' },
      silhouettes: ['Jewellery'],
      fabrics: ['Silk'],
      crafts: ['Embroidered']
    },
    LUXE: {
      kicker: 'Vastra Couture',
      title: 'Heirloom Wedding Ensembles',
      image: '/src/assets/images/vastra_trend_celeb_1795856811763.jpg',
      filter: { type: 'department', value: 'Luxe', label: 'Vastra Luxe' },
      silhouettes: ['Sarees', 'Lehenga Sets', 'Suit Sets'],
      fabrics: ['Organza', 'Raw Silk', 'Silk'],
      crafts: ['Gota Patti', 'Embroidered', 'Organza & Chanderi']
    }
  };

  const VERIFIED_REVIEWS = [
    {
      author: 'Ananya Deshmukh',
      city: 'Mumbai',
      rating: 5,
      quote: 'The ivory Chanderi drape feels feather-light yet photographs like pure heirloom couture. Arrived neatly pressed in 36 hours.',
      productCode: 'VAS-CAT-001',
      productName: 'Embroidered Chanderi Suit Set'
    },
    {
      author: 'Meera Krishnan',
      city: 'Bengaluru',
      rating: 5,
      quote: 'Wore the Champagne Tissue Organza saree to my sister’s reception — the antique gota patti border shimmered subtly all evening.',
      productCode: 'VAS-CAT-002',
      productName: 'Champagne Tissue Organza Gota Saree'
    },
    {
      author: 'Rohan Malhotra',
      city: 'New Delhi',
      rating: 5,
      quote: 'Impeccable shoulder tailoring on the Ivory Zardozi Sherwani. The antique gold embroidery is refined without feeling heavy.',
      productCode: 'VAS-FST-001',
      productName: 'Ivory Zardozi Heritage Silk Sherwani'
    },
    {
      author: 'Kavya Reddy',
      city: 'Hyderabad',
      rating: 5,
      quote: 'Ordered the Jaipur Handblock Co-ord Set for a daytime brunch and immediately came back for two more colors. True to size.',
      productCode: 'VAS-CAT-003',
      productName: 'Jaipur Handblock Terracotta Co-ord Set'
    },
    {
      author: 'Priya Nair',
      city: 'Kochi',
      rating: 5,
      quote: 'The Marigold Gota Patti Sharara Set was the highlight of our Haldi ceremony. Rich color, breathable lining, zero itching.',
      productCode: 'VAS-CAT-005',
      productName: 'Marigold Gota Patti Haldi Sharara Set'
    }
  ];

  // Storefront reactive state
  const state = {
    products: [],
    selectedSizes: {}, // { [productId]: 'M' }
    activeFilter: null, // { type, value, label }
    searchQuery: '',
    sortBy: 'featured',
    qvProductId: null,
    qvSize: 'M'
  };

  // ================= HELPERS =================
  function esc(val) {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function parseNumericPrice(raw, fallback = 4999) {
    if (typeof raw === 'number' && !Number.isNaN(raw) && raw > 0) return raw;
    const digits = parseInt(String(raw || '').replace(/[^0-9]/g, ''), 10);
    return Number.isNaN(digits) || digits <= 0 ? fallback : digits;
  }

  function formatINR(num) {
    return '₹' + Number(num || 0).toLocaleString('en-IN');
  }

  function normalizeProduct(raw) {
    const salePrice = parseNumericPrice(raw.salePrice ?? raw.price, 4999);
    const regularPrice = parseNumericPrice(raw.regularPrice, Math.round(salePrice * 1.65 / 100) * 100 - 1);
    const safeRegular = regularPrice > salePrice ? regularPrice : Math.round(salePrice * 1.4 / 100) * 100 - 1;
    const discountPercent = typeof raw.discountPercent === 'number' && raw.discountPercent > 0
      ? raw.discountPercent
      : Math.max(10, Math.round((1 - salePrice / safeRegular) * 100));

    const dept = raw.department || (raw.collection === 'festive' ? 'Menswear' : 'Womenswear');
    const silhouette = raw.silhouette || raw.category || 'Suit Sets';

    return {
      ...raw,
      id: raw.id || raw.code || ('vas-' + Math.random().toString(36).slice(2, 8)),
      code: raw.code || 'VAS-GEN',
      name: raw.name || 'Vastra Artisan Ensemble',
      department: dept,
      silhouette,
      category: raw.category || silhouette,
      fabric: raw.fabric || 'Chanderi',
      craft: raw.craft || 'Embroidered',
      color: raw.color || 'Ivory',
      occasion: raw.occasion || 'Festive',
      price: salePrice,
      salePrice,
      regularPrice: safeRegular,
      discountPercent,
      isNew: raw.isNew !== undefined ? Boolean(raw.isNew) : true,
      isBestseller: Boolean(raw.isBestseller),
      readyToShip: raw.readyToShip !== undefined ? Boolean(raw.readyToShip) : true,
      isFestiveSale: raw.isFestiveSale !== undefined ? Boolean(raw.isFestiveSale) : discountPercent >= 40,
      isMensFestive: raw.isMensFestive !== undefined ? Boolean(raw.isMensFestive) : dept === 'Menswear',
      trendTags: Array.isArray(raw.trendTags) ? raw.trendTags : [],
      sizes: Array.isArray(raw.sizes) && raw.sizes.length ? raw.sizes : DEFAULT_SIZES,
      image: raw.image || '/src/assets/images/vastra_hero_festive_1795856807350.jpg',
      secondaryImage: raw.secondaryImage || raw.image || '/catalog-images/vas-wed-001.jpg',
      description: raw.description || 'Crafted in our Jaipur atelier with fine natural textiles and hand-finished heirloom detailing.',
      deliveryEstimate: raw.deliveryEstimate || (raw.readyToShip ? 'Dispatches in 24–48 hrs' : 'Atelier Tailoring · 5–7 Days')
    };
  }

  let toastTimer = null;
  function showToast(message) {
    const el = document.getElementById('sfToast');
    if (!el) return;
    el.textContent = message;
    el.classList.add('is-visible');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('is-visible'), 2800);
  }

  function syncCartBadge() {
    const badge = document.getElementById('cartCountBadge');
    const count = window.VastraCart ? window.VastraCart.count() : 0;
    if (badge) {
      badge.textContent = String(count);
      if (badge.hasAttribute('data-hide-zero')) {
        badge.hidden = count === 0;
      }
    }
    const cartBtn = document.getElementById('openCartBtn');
    if (cartBtn) {
      const label = count > 0 ? `Shopping Bag (${count} ${count === 1 ? 'item' : 'items'})` : 'Shopping Bag';
      cartBtn.setAttribute('aria-label', label);
      cartBtn.setAttribute('title', label);
    }
  }

  // ================= PRODUCT CARD RENDERER =================
  function renderProductCard(product) {
    const activeSize = state.selectedSizes[product.id] || 'M';
    const isWishlisted = Boolean(window.VastraWishlist && window.VastraWishlist.has(product.id));
    const sizesHtml = DEFAULT_SIZES.map(sz => `
      <button
        type="button"
        class="size-pill ${activeSize === sz ? 'is-selected' : ''}"
        data-size-pick="${esc(product.id)}"
        data-size="${esc(sz)}"
        aria-pressed="${activeSize === sz ? 'true' : 'false'}"
      >${esc(sz)}</button>
    `).join('');

    return `
      <article class="pcard" data-product-card="${esc(product.id)}">
        <div class="pcard__media-wrap" data-open-qv="${esc(product.id)}" role="button" tabindex="0" aria-label="View ${esc(product.name)}">
          ${product.isNew ? `<span class="pcard__flag pcard__flag--new">NEW</span>` : ''}
          ${product.discountPercent > 0 ? `<span class="pcard__flag pcard__flag--off tabular">${esc(product.discountPercent)}% OFF</span>` : ''}
          <button
            type="button"
            class="pcard__wish-btn ${isWishlisted ? 'is-wishlisted' : ''}"
            data-wishlist-toggle="${esc(product.id)}"
            aria-pressed="${isWishlisted ? 'true' : 'false'}"
            aria-label="${isWishlisted ? `Remove ${esc(product.name)} from wishlist` : `Save ${esc(product.name)} to wishlist`}"
          >
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>
            </svg>
          </button>
          <img
            src="${esc(product.image)}"
            alt="${esc(product.name)}"
            class="pcard__img pcard__img--primary"
            loading="lazy"
            referrerpolicy="no-referrer"
            onerror="this.style.display='none'; this.parentElement.querySelector('.pcard__fallback').hidden=false;"
          >
          ${product.secondaryImage && product.secondaryImage !== product.image ? `
            <img
              src="${esc(product.secondaryImage)}"
              alt="${esc(product.name)} alternate view"
              class="pcard__img pcard__img--secondary"
              loading="lazy"
              referrerpolicy="no-referrer"
              onerror="this.style.display='none';"
            >
          ` : ''}
          <div class="pcard__fallback" hidden>
            <span class="pcard__fallback-mark">VASTRA</span>
            <span>${esc(product.fabric)} · ${esc(product.craft)}</span>
          </div>
        </div>

        <div class="pcard__body">
          <div class="pcard__meta">${esc(product.fabric)} · ${esc(product.craft)}</div>
          <h3 class="pcard__title" data-open-qv="${esc(product.id)}">${esc(product.name)}</h3>
          <div class="pcard__pricing">
            <span class="pcard__sale">${formatINR(product.salePrice)}</span>
            <span class="pcard__regular">${formatINR(product.regularPrice)}</span>
            <span class="pcard__pct">${esc(product.discountPercent)}% OFF</span>
          </div>
          <div class="pcard__sizes" role="group" aria-label="Select size for ${esc(product.name)}">
            ${sizesHtml}
          </div>
          <div class="pcard__cta">
            <button type="button" class="pcard__add-btn" data-add-cart="${esc(product.id)}">
              Add to Cart
            </button>
          </div>
        </div>
      </article>
    `;
  }

  // ================= FILTERING & CAROUSEL QUERIES =================
  function matchesFilter(product, filter) {
    if (!filter) return true;
    const val = String(filter.value || '').toLowerCase();
    switch (filter.type) {
      case 'collection':
        if (val === 'new') return product.isNew;
        if (val === 'bestseller') return product.isBestseller;
        if (val === 'ready-to-ship') return product.readyToShip;
        if (val === 'festive-sale') return product.isFestiveSale;
        if (val === 'mens-festive') return product.isMensFestive;
        if (val === 'wishlist') return Boolean(window.VastraWishlist && window.VastraWishlist.has(product.id));
        if (val === 'all') return true;
        return true;
      case 'department':
        return product.department.toLowerCase() === val;
      case 'silhouette':
        return product.silhouette.toLowerCase() === val || product.category.toLowerCase() === val;
      case 'fabric':
        return product.fabric.toLowerCase().includes(val);
      case 'craft':
        return product.craft.toLowerCase().includes(val);
      case 'color':
        return product.color.toLowerCase().includes(val);
      case 'occasion':
        return product.occasion.toLowerCase().includes(val);
      case 'trend':
        return product.trendTags.some(t => t.toLowerCase() === val);
      case 'maxPrice':
        return product.salePrice <= Number(filter.value);
      case 'minPrice':
        return product.salePrice >= Number(filter.value);
      default:
        return true;
    }
  }

  function getFilteredProducts() {
    let list = state.products.filter(p => matchesFilter(p, state.activeFilter));

    if (state.searchQuery.trim()) {
      const q = state.searchQuery.toLowerCase().trim();
      list = list.filter(p =>
        p.name.toLowerCase().includes(q) ||
        p.code.toLowerCase().includes(q) ||
        p.department.toLowerCase().includes(q) ||
        p.silhouette.toLowerCase().includes(q) ||
        p.fabric.toLowerCase().includes(q) ||
        p.craft.toLowerCase().includes(q) ||
        p.color.toLowerCase().includes(q) ||
        p.occasion.toLowerCase().includes(q) ||
        p.description.toLowerCase().includes(q)
      );
    }

    const sorted = [...list];
    if (state.sortBy === 'price-asc') {
      sorted.sort((a, b) => a.salePrice - b.salePrice);
    } else if (state.sortBy === 'price-desc') {
      sorted.sort((a, b) => b.salePrice - a.salePrice);
    } else if (state.sortBy === 'discount-desc') {
      sorted.sort((a, b) => b.discountPercent - a.discountPercent);
    }
    return sorted;
  }

  function applyFilter(filter, scrollToView = true) {
    state.activeFilter = filter;
    closeMegaMenu();
    renderFilteredSection();
    updateActiveNavHighlight();

    const section = document.getElementById('filteredSection');
    if (scrollToView && section && !section.hidden) {
      section.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function clearFilters() {
    state.activeFilter = null;
    state.searchQuery = '';
    state.sortBy = 'featured';
    const searchInput = document.getElementById('sfSearchInput');
    const clearBtn = document.getElementById('sfSearchClear');
    if (searchInput) searchInput.value = '';
    if (clearBtn) clearBtn.hidden = true;
    renderFilteredSection();
    updateActiveNavHighlight();
  }

  function updateActiveNavHighlight() {
    document.querySelectorAll('.sf-nav__link').forEach(link => {
      const type = link.dataset.filterType;
      const val = link.dataset.filterValue;
      const isMatch = Boolean(
        state.activeFilter &&
        state.activeFilter.type === type &&
        String(state.activeFilter.value).toLowerCase() === String(val).toLowerCase()
      );
      link.classList.toggle('is-active', isMatch);
    });
  }

  // ================= SECTION RENDERERS =================
  function renderFilteredSection() {
    const section = document.getElementById('filteredSection');
    const titleEl = document.getElementById('filteredTitle');
    const metaEl = document.getElementById('filteredMeta');
    const gridEl = document.getElementById('filteredGrid');
    const sortEl = document.getElementById('filteredSort');
    if (!section || !gridEl) return;

    const hasActiveQuery = Boolean(state.activeFilter || state.searchQuery.trim());
    if (!hasActiveQuery) {
      section.hidden = true;
      return;
    }

    const matches = getFilteredProducts();
    section.hidden = false;

    let heading = state.activeFilter?.label || 'Search Results';
    if (state.searchQuery.trim() && state.activeFilter) {
      heading = `${state.activeFilter.label} · “${state.searchQuery.trim()}”`;
    } else if (state.searchQuery.trim()) {
      heading = `Search: “${state.searchQuery.trim()}”`;
    }

    if (titleEl) titleEl.textContent = heading;
    if (metaEl) metaEl.textContent = `${matches.length} ${matches.length === 1 ? 'ensemble' : 'ensembles'} available`;
    if (sortEl) sortEl.value = state.sortBy;

    if (!matches.length) {
      gridEl.className = '';
      gridEl.innerHTML = `
        <div class="sf-empty-state">
          <h3>No Ensembles Matched</h3>
          <p>Try exploring another silhouette, fabric, or clearing your search query.</p>
          <button type="button" class="sf-btn-outline" style="margin-top:20px;" id="btnResetEmptyFilter">View Full Storefront</button>
        </div>
      `;
      document.getElementById('btnResetEmptyFilter')?.addEventListener('click', clearFilters);
      return;
    }

    gridEl.className = 'sf-grid-4';
    gridEl.innerHTML = matches.map(renderProductCard).join('');
  }

  function renderCarousels() {
    const mounts = [
      { id: 'carouselNew', items: state.products.filter(p => p.isNew) },
      { id: 'carouselBestsellers', items: state.products.filter(p => p.isBestseller) },
      { id: 'carouselReadyToShip', items: state.products.filter(p => p.readyToShip) },
      { id: 'carouselFestiveSale', items: state.products.filter(p => p.isFestiveSale) },
      { id: 'carouselMensFestive', items: state.products.filter(p => p.isMensFestive) }
    ];

    mounts.forEach(({ id, items }) => {
      const track = document.getElementById(id);
      if (!track) return;
      const list = items.length ? items : state.products.slice(0, 8);
      track.innerHTML = list.map(renderProductCard).join('');
    });
  }

  function renderSilhouetteGrid() {
    const grid = document.getElementById('silhouetteGrid');
    if (!grid) return;
    grid.innerHTML = SILHOUETTES.map(sil => {
      const count = state.products.filter(p => p.silhouette.toLowerCase() === sil.name.toLowerCase()).length;
      return `
        <button type="button" class="cat-tile" data-filter-type="silhouette" data-filter-value="${esc(sil.name)}" data-filter-label="${esc(sil.name)}">
          <div class="cat-tile__frame">
            <img src="${esc(sil.image)}" alt="${esc(sil.name)}" loading="lazy" referrerpolicy="no-referrer">
          </div>
          <span class="cat-tile__name">${esc(sil.name)}</span>
          <span class="cat-tile__count tabular">${count} ${count === 1 ? 'Style' : 'Styles'}</span>
        </button>
      `;
    }).join('');
  }

  function renderCraftGrid() {
    const grid = document.getElementById('craftGrid');
    if (!grid) return;
    grid.innerHTML = CRAFTS.map(cr => `
      <button type="button" class="craft-tile" data-filter-type="craft" data-filter-value="${esc(cr.name)}" data-filter-label="${esc(cr.name)}">
        <img src="${esc(cr.image)}" alt="${esc(cr.name)}" loading="lazy" referrerpolicy="no-referrer">
        <div class="craft-tile__scrim" aria-hidden="true"></div>
        <div class="craft-tile__body">
          <div class="craft-tile__title">${esc(cr.name)}</div>
          <div class="craft-tile__sub">${esc(cr.sub)}</div>
        </div>
      </button>
    `).join('');
  }

  function renderReviews() {
    const track = document.getElementById('reviewsTrack');
    if (!track) return;
    track.innerHTML = VERIFIED_REVIEWS.map(rev => `
      <article class="review-card">
        <div class="review-card__stars" aria-label="${rev.rating} out of 5 stars">★★★★★</div>
        <p class="review-card__quote">“${esc(rev.quote)}”</p>
        <div class="review-card__author">${esc(rev.author)} <span>· ${esc(rev.city)} · Verified Buyer</span></div>
        <button type="button" class="review-card__outfit" data-open-qv-code="${esc(rev.productCode)}">
          <span>Purchased: ${esc(rev.productName)}</span>
          <span aria-hidden="true">→</span>
        </button>
      </article>
    `).join('');
  }

  // ================= MEGA-MENU =================
  let megaCloseTimer = null;

  function openMegaMenu(deptKey) {
    const config = MEGA_MENU_CONFIG[deptKey];
    const panel = document.getElementById('sfMegaMenu');
    const content = document.getElementById('sfMegaMenuContent');
    if (!config || !panel || !content) return;

    clearTimeout(megaCloseTimer);

    document.querySelectorAll('.sf-nav__link[data-mega]').forEach(btn => {
      btn.setAttribute('aria-expanded', btn.dataset.mega === deptKey ? 'true' : 'false');
    });

    const renderList = (type, items) => items.map(item => `
      <li>
        <button type="button" class="sf-megamenu__btn" data-filter-type="${esc(type)}" data-filter-value="${esc(item)}" data-filter-label="${esc(item)}">
          ${esc(item)}
        </button>
      </li>
    `).join('');

    content.innerHTML = `
      <div>
        <div class="sf-megamenu__col-title">By Silhouette</div>
        <ul class="sf-megamenu__list">${renderList('silhouette', config.silhouettes)}</ul>
      </div>
      <div>
        <div class="sf-megamenu__col-title">By Fabric</div>
        <ul class="sf-megamenu__list">${renderList('fabric', config.fabrics)}</ul>
      </div>
      <div>
        <div class="sf-megamenu__col-title">By Craft & Work</div>
        <ul class="sf-megamenu__list">${renderList('craft', config.crafts)}</ul>
      </div>
      <button type="button" class="sf-megamenu__feature" data-filter-type="${esc(config.filter.type)}" data-filter-value="${esc(config.filter.value)}" data-filter-label="${esc(config.filter.label)}">
        <img src="${esc(config.image)}" alt="${esc(config.title)}" referrerpolicy="no-referrer">
        <div class="sf-megamenu__feature-cap">
          <div class="sf-megamenu__feature-kicker">${esc(config.kicker)}</div>
          <div class="sf-megamenu__feature-title">${esc(config.title)}</div>
        </div>
      </button>
    `;

    panel.classList.add('is-open');
    panel.setAttribute('aria-hidden', 'false');
  }

  function closeMegaMenu(immediate = false) {
    const panel = document.getElementById('sfMegaMenu');
    if (!panel) return;
    const hide = () => {
      panel.classList.remove('is-open');
      panel.setAttribute('aria-hidden', 'true');
      document.querySelectorAll('.sf-nav__link[data-mega]').forEach(btn => {
        btn.setAttribute('aria-expanded', 'false');
      });
    };
    clearTimeout(megaCloseTimer);
    if (immediate) hide();
    else megaCloseTimer = setTimeout(hide, 150);
  }

  // ================= PRODUCT QUICK-VIEW MODAL =================
  function openQuickView(product) {
    const dialog = document.getElementById('qvDialog');
    const body = document.getElementById('qvBody');
    if (!dialog || !body || !product) return;

    state.qvProductId = product.id;
    state.qvSize = state.selectedSizes[product.id] || 'M';

    const thumbs = [product.image, product.secondaryImage].filter((u, idx, arr) => u && arr.indexOf(u) === idx);
    const waText = encodeURIComponent(`Hello Vastra, I would like to enquire about ${product.name} (${product.code}) in size ${state.qvSize}.`);

    body.innerHTML = `
      <div class="qv-grid">
        <div class="qv-gallery">
          <img id="qvMainImg" src="${esc(product.image)}" alt="${esc(product.name)}" class="qv-main-img" referrerpolicy="no-referrer">
          ${thumbs.length > 1 ? `
            <div class="qv-thumbs">
              ${thumbs.map((src, i) => `
                <button type="button" class="qv-thumb ${i === 0 ? 'is-active' : ''}" data-qv-thumb="${esc(src)}" aria-label="View angle ${i + 1}">
                  <img src="${esc(src)}" alt="" referrerpolicy="no-referrer">
                </button>
              `).join('')}
            </div>
          ` : ''}
        </div>

        <div class="qv-details">
          <button type="button" class="qv-close" id="qvCloseBtn" aria-label="Close quick view">
            <svg viewBox="0 0 14 14" width="14" height="14" stroke="currentColor" stroke-width="1.4"><path d="M1 1l12 12M13 1L1 13"/></svg>
          </button>

          <div class="qv-code">${esc(product.code)} · ${esc(product.department)}</div>
          <h2 class="qv-title">${esc(product.name)}</h2>

          <div class="pcard__pricing">
            <span class="pcard__sale" style="font-size:1.3rem;">${formatINR(product.salePrice)}</span>
            <span class="pcard__regular" style="font-size:0.95rem;">${formatINR(product.regularPrice)}</span>
            <span class="pcard__pct" style="font-size:0.86rem;">${esc(product.discountPercent)}% OFF</span>
          </div>

          <p class="qv-desc">${esc(product.description)}</p>

          <div class="qv-specs">
            <div><div class="qv-spec-label">Silhouette</div><div class="qv-spec-val">${esc(product.silhouette)}</div></div>
            <div><div class="qv-spec-label">Fabric</div><div class="qv-spec-val">${esc(product.fabric)}</div></div>
            <div><div class="qv-spec-label">Craft & Work</div><div class="qv-spec-val">${esc(product.craft)}</div></div>
            <div><div class="qv-spec-label">Dispatch</div><div class="qv-spec-val">${esc(product.deliveryEstimate)}</div></div>
          </div>

          <div>
            <div class="qv-spec-label" style="margin-bottom:8px;">Select Size</div>
            <div class="pcard__sizes" id="qvSizeGroup">
              ${DEFAULT_SIZES.map(sz => `
                <button type="button" class="size-pill ${state.qvSize === sz ? 'is-selected' : ''}" data-qv-size="${esc(sz)}">${esc(sz)}</button>
              `).join('')}
            </div>
          </div>

          <div class="qv-actions">
            <button type="button" class="sf-btn-gold" id="qvAddCartBtn">Add to Bag — ${formatINR(product.salePrice)}</button>
            <button type="button" class="qv-wish-btn ${window.VastraWishlist && window.VastraWishlist.has(product.id) ? 'is-wishlisted' : ''}" id="qvWishBtn" aria-pressed="${window.VastraWishlist && window.VastraWishlist.has(product.id) ? 'true' : 'false'}">
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>
              </svg>
              <span>${window.VastraWishlist && window.VastraWishlist.has(product.id) ? 'Saved in Wishlist' : 'Save to Wishlist'}</span>
            </button>
            <a href="https://wa.me/${WHATSAPP_PHONE}?text=${waText}" target="_blank" rel="noopener noreferrer" class="sf-btn-outline" style="width:100%;">
              Bespoke Sizing via WhatsApp
            </a>
          </div>
        </div>
      </div>
    `;

    if (!dialog.open) dialog.showModal();

    document.getElementById('qvCloseBtn')?.addEventListener('click', () => dialog.close());
    body.querySelectorAll('[data-qv-thumb]').forEach(btn => {
      btn.addEventListener('click', () => {
        const mainImg = document.getElementById('qvMainImg');
        if (mainImg) mainImg.src = btn.dataset.qvThumb;
        body.querySelectorAll('[data-qv-thumb]').forEach(b => b.classList.remove('is-active'));
        btn.classList.add('is-active');
      });
    });

    body.querySelectorAll('[data-qv-size]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.qvSize = btn.dataset.qvSize;
        state.selectedSizes[product.id] = state.qvSize;
        body.querySelectorAll('[data-qv-size]').forEach(b => b.classList.toggle('is-selected', b.dataset.qvSize === state.qvSize));
      });
    });

    document.getElementById('qvAddCartBtn')?.addEventListener('click', () => {
      addProductToBag(product, state.qvSize);
      dialog.close();
    });

    document.getElementById('qvWishBtn')?.addEventListener('click', () => {
      const result = toggleWishlistItem(product, state.qvSize);
      const qvWishBtn = document.getElementById('qvWishBtn');
      if (qvWishBtn && result) {
        qvWishBtn.classList.toggle('is-wishlisted', result.saved);
        qvWishBtn.setAttribute('aria-pressed', result.saved ? 'true' : 'false');
        const labelSpan = qvWishBtn.querySelector('span');
        if (labelSpan) labelSpan.textContent = result.saved ? 'Saved in Wishlist' : 'Save to Wishlist';
      }
    });
  }

  function addProductToBag(product, size) {
    if (!product) return;
    if (window.VastraCart) {
      window.VastraCart.add({
        id: product.id,
        code: product.code,
        name: product.name,
        price: product.salePrice,
        image: product.image,
        category: product.silhouette
      }, size, 1);
      syncCartBadge();
    }
    showToast(`Added ${product.name} (${size}) to your bag.`);
  }

  // ================= WISHLIST DRAWER & STATE SYNC =================
  function syncWishlistCardButtons() {
    document.querySelectorAll('[data-wishlist-toggle]').forEach(btn => {
      const id = btn.dataset.wishlistToggle;
      const saved = Boolean(window.VastraWishlist && window.VastraWishlist.has(id));
      const product = state.products.find(p => p.id === id);
      const name = product ? product.name : 'ensemble';
      btn.classList.toggle('is-wishlisted', saved);
      btn.setAttribute('aria-pressed', saved ? 'true' : 'false');
      btn.setAttribute('aria-label', saved ? `Remove ${name} from wishlist` : `Save ${name} to wishlist`);
    });
  }

  function toggleWishlistItem(product, size, triggerBtn) {
    if (!product || !window.VastraWishlist) return null;
    const res = window.VastraWishlist.toggle(product, size || state.selectedSizes[product.id] || 'M');
    if (triggerBtn) {
      triggerBtn.classList.remove('is-popping');
      void triggerBtn.offsetWidth;
      triggerBtn.classList.add('is-popping');
    }
    syncWishlistCardButtons();
    renderWishlistDrawer();
    if (state.activeFilter && state.activeFilter.type === 'collection' && state.activeFilter.value === 'wishlist') {
      renderFilteredSection();
    }
    showToast(res.saved ? `Saved ${product.name} to your wishlist.` : `Removed ${product.name} from your wishlist.`);
    return res;
  }

  function resolveWishlistItems() {
    const saved = window.VastraWishlist ? window.VastraWishlist.get() : [];
    return saved.map(item => {
      const live = state.products.find(p => String(p.id) === String(item.id));
      if (!live) return item;
      return {
        ...item,
        code: live.code,
        name: live.name,
        salePrice: live.salePrice,
        regularPrice: live.regularPrice,
        discountPercent: live.discountPercent,
        image: live.image,
        silhouette: live.silhouette,
        fabric: live.fabric,
        craft: live.craft
      };
    });
  }

  function renderWishlistSyncBar() {
    const bar = document.getElementById('wishlistSyncBar');
    if (!bar) return;

    const sync = window.VastraWishlist?.getSyncState?.() || { mode: 'local', email: null, syncing: false, error: null };
    const patron = window.VastraAuth?.getUser?.() || null;
    const isSignedIn = Boolean((sync.mode !== 'local' && sync.email) || (patron && patron.email));

    if (!isSignedIn) {
      bar.innerHTML = `
        <p class="wl-sync-bar__prompt">Sign in to sync your wishlist across devices.</p>
        <div class="wl-sync-bar__actions">
          <button type="button" class="wl-sync-bar__google-btn" id="wlGoogleSignInBtn">
            <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
              <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
              <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
              <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"/>
              <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"/>
            </svg>
            <span>Sign in with Google</span>
          </button>
          <button type="button" class="wl-sync-bar__link" id="wlPatronSignInBtn">Patron Sign In</button>
        </div>
      `;
      return;
    }

    const email = sync.email || patron?.email || '';
    const channelLabel = sync.mode === 'firestore'
      ? (sync.syncing ? 'Syncing…' : 'Cross-device')
      : (sync.syncing ? 'Syncing…' : 'Patron Account');

    bar.innerHTML = `
      <div class="wl-sync-bar__signed">
        <span class="wl-sync-bar__meta">Synced to <strong>${esc(email)}</strong> · ${esc(channelLabel)}</span>
        <a href="/profile#wishlist" class="wl-sync-bar__link">Profile Wishlist →</a>
      </div>
      ${sync.error ? `<div class="wl-sync-bar__err">${esc(sync.error)}</div>` : ''}
    `;
  }

  function syncAccountHeaderLink() {
    const accountBtn = document.getElementById('sfAccountBtn');
    if (!accountBtn) return;
    const patron = window.VastraAuth?.getUser?.();
    if (patron && (patron.email || patron.name)) {
      const label = `My Profile (${patron.email || patron.name})`;
      accountBtn.setAttribute('aria-label', label);
      accountBtn.setAttribute('title', label);
    } else {
      accountBtn.setAttribute('aria-label', 'Sign in or open My Profile');
      accountBtn.setAttribute('title', 'Sign in or My Profile');
    }
  }

  function renderWishlistDrawer() {
    const listEl = document.getElementById('wishlistItemsList');
    const countEl = document.getElementById('wishlistDrawerCount');
    const footEl = document.getElementById('wishlistFooter');
    if (!listEl) return;

    renderWishlistSyncBar();

    const items = resolveWishlistItems();
    if (countEl) countEl.textContent = `(${items.length})`;
    if (footEl) footEl.hidden = items.length === 0;

    if (!items.length) {
      listEl.innerHTML = `
        <div class="wl-empty">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.3" aria-hidden="true">
            <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>
          </svg>
          <h3 class="wl-empty__title">Your wishlist is empty</h3>
          <p class="wl-empty__desc">Tap the heart icon on any Vastra ensemble to save favorites here across visits.</p>
          <button type="button" class="sf-btn-outline" id="wlExploreBtn" style="margin-top:8px;">
            Explore New Arrivals
          </button>
        </div>
      `;
      document.getElementById('wlExploreBtn')?.addEventListener('click', () => {
        closeWishlistDrawer();
        applyFilter({ type: 'collection', value: 'new', label: 'New Arrivals' });
      });
      return;
    }

    listEl.innerHTML = items.map(item => {
      const chosenSize = item.selectedSize || state.selectedSizes[item.id] || 'M';
      return `
        <article class="wl-item" data-wl-item="${esc(item.id)}">
          <button type="button" class="wl-item__thumb-btn" data-wl-qv="${esc(item.id)}" aria-label="Quick view ${esc(item.name)}">
            <img src="${esc(item.image)}" alt="${esc(item.name)}" class="wl-item__thumb" loading="lazy" referrerpolicy="no-referrer">
          </button>
          <div class="wl-item__info">
            <div class="wl-item__top">
              <button type="button" class="wl-item__title" data-wl-qv="${esc(item.id)}">${esc(item.name)}</button>
              <button type="button" class="wl-item__remove" data-wl-remove="${esc(item.id)}" aria-label="Remove ${esc(item.name)} from wishlist">
                <svg viewBox="0 0 14 14" width="12" height="12" stroke="currentColor" stroke-width="1.5"><path d="M1 1l12 12M13 1L1 13"/></svg>
              </button>
            </div>
            <div class="wl-item__meta">${esc(item.fabric)} · ${esc(item.craft)}</div>
            <div class="pcard__pricing">
              <span class="pcard__sale">${formatINR(item.salePrice)}</span>
              ${item.regularPrice > item.salePrice ? `<span class="pcard__regular">${formatINR(item.regularPrice)}</span>` : ''}
              ${item.discountPercent > 0 ? `<span class="pcard__pct">${esc(item.discountPercent)}% OFF</span>` : ''}
            </div>
            <div class="wl-item__controls">
              <label for="wlSize-${esc(item.id)}" class="sr-only">Size for ${esc(item.name)}</label>
              <select id="wlSize-${esc(item.id)}" class="wl-item__size" data-wl-size="${esc(item.id)}">
                ${DEFAULT_SIZES.map(sz => `<option value="${esc(sz)}" ${chosenSize === sz ? 'selected' : ''}>${esc(sz)}</option>`).join('')}
              </select>
              <button type="button" class="wl-item__bag-btn" data-wl-move-bag="${esc(item.id)}">
                Move to Bag
              </button>
            </div>
          </div>
        </article>
      `;
    }).join('');
  }

  function openWishlistDrawer() {
    renderWishlistDrawer();
    const backdrop = document.getElementById('wishlistBackdrop');
    const drawer = document.getElementById('wishlistDrawer');
    if (backdrop && drawer) {
      backdrop.classList.add('is-open');
      drawer.classList.add('is-open');
      backdrop.setAttribute('aria-hidden', 'false');
      drawer.setAttribute('aria-hidden', 'false');
      document.getElementById('closeWishlistBtn')?.focus();
    }
  }

  function closeWishlistDrawer() {
    const backdrop = document.getElementById('wishlistBackdrop');
    const drawer = document.getElementById('wishlistDrawer');
    if (backdrop && drawer) {
      backdrop.classList.remove('is-open');
      drawer.classList.remove('is-open');
      backdrop.setAttribute('aria-hidden', 'true');
      drawer.setAttribute('aria-hidden', 'true');
    }
    if (window.location.hash === '#wishlist') {
      history.replaceState(null, '', window.location.pathname + window.location.search);
    }
  }

  // ================= EVENT DELEGATION & WIRING =================
  function bindGlobalEvents() {
    // Live Search Input
    const searchInput = document.getElementById('sfSearchInput');
    const clearBtn = document.getElementById('sfSearchClear');
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        state.searchQuery = e.target.value;
        if (clearBtn) clearBtn.hidden = !state.searchQuery.trim();
        renderFilteredSection();
      });
    }
    if (clearBtn) {
      clearBtn.addEventListener('click', () => {
        state.searchQuery = '';
        if (searchInput) {
          searchInput.value = '';
          searchInput.focus();
        }
        clearBtn.hidden = true;
        renderFilteredSection();
      });
    }

    // Sort & Clear Filter buttons
    document.getElementById('filteredSort')?.addEventListener('change', (e) => {
      state.sortBy = e.target.value;
      renderFilteredSection();
    });
    document.getElementById('btnClearFilter')?.addEventListener('click', clearFilters);

    // Mega-Menu hover & focus behavior
    const navWrap = document.getElementById('sfNavWrap');
    const megaPanel = document.getElementById('sfMegaMenu');
    document.querySelectorAll('.sf-nav__link[data-mega]').forEach(link => {
      link.addEventListener('mouseenter', () => openMegaMenu(link.dataset.mega));
      link.addEventListener('focus', () => openMegaMenu(link.dataset.mega));
    });
    document.querySelectorAll('.sf-nav__link:not([data-mega])').forEach(link => {
      link.addEventListener('mouseenter', () => closeMegaMenu(true));
    });
    navWrap?.addEventListener('mouseleave', () => closeMegaMenu(false));
    megaPanel?.addEventListener('mouseenter', () => clearTimeout(megaCloseTimer));

    // Carousel Left/Right Navigation Arrows
    document.querySelectorAll('[data-carousel-scroll]').forEach(btn => {
      btn.addEventListener('click', () => {
        const targetId = btn.dataset.carouselScroll;
        const dir = Number(btn.dataset.dir) || 1;
        const track = document.getElementById(targetId);
        if (!track) return;
        const step = Math.max(280, Math.round(track.clientWidth * 0.85));
        track.scrollBy({ left: dir * step, behavior: 'smooth' });
      });
    });

    // Wishlist drawer triggers & controls
    document.getElementById('openWishlistBtn')?.addEventListener('click', (e) => {
      e.preventDefault();
      openWishlistDrawer();
    });
    document.getElementById('closeWishlistBtn')?.addEventListener('click', closeWishlistDrawer);
    document.getElementById('wishlistBackdrop')?.addEventListener('click', closeWishlistDrawer);

    // Account header button: open dismissible sign-in dialog for guests, navigate to /profile when signed in
    document.getElementById('sfAccountBtn')?.addEventListener('click', (e) => {
      if (window.VastraAuth && !window.VastraAuth.isAuthenticated()) {
        e.preventDefault();
        window.VastraAuth.openGate({ dismissible: true });
      }
    });

    // Wishlist sync bar actions (Google Sign-In / Patron Sign-In)
    document.getElementById('wishlistSyncBar')?.addEventListener('click', async (e) => {
      const googleBtn = e.target.closest('#wlGoogleSignInBtn');
      if (googleBtn && window.VastraAuth) {
        googleBtn.disabled = true;
        try {
          await window.VastraAuth.signInWithFirebaseGoogle();
          showToast('Signed in — your wishlist now syncs across devices.');
        } catch (err) {
          const msg = err && err.code === 'auth/popup-closed-by-user'
            ? 'Google sign-in was cancelled.'
            : 'Could not complete Google Sign-In. Try Patron Sign In.';
          showToast(msg);
        } finally {
          googleBtn.disabled = false;
        }
        return;
      }

      const patronBtn = e.target.closest('#wlPatronSignInBtn');
      if (patronBtn && window.VastraAuth) {
        closeWishlistDrawer();
        window.VastraAuth.openGate({ dismissible: true });
      }
    });

    document.getElementById('wishlistViewGridBtn')?.addEventListener('click', () => {
      closeWishlistDrawer();
      applyFilter({ type: 'collection', value: 'wishlist', label: 'My Wishlist' });
    });

    document.getElementById('wishlistAddAllBtn')?.addEventListener('click', () => {
      const items = resolveWishlistItems();
      if (!items.length) return;
      items.forEach(item => {
        const size = item.selectedSize || state.selectedSizes[item.id] || 'M';
        if (window.VastraCart) {
          window.VastraCart.add({
            id: item.id,
            code: item.code,
            name: item.name,
            price: item.salePrice,
            image: item.image,
            category: item.silhouette
          }, size, 1);
        }
      });
      syncCartBadge();
      closeWishlistDrawer();
      showToast(`Added ${items.length} wishlisted ${items.length === 1 ? 'ensemble' : 'ensembles'} to your bag.`);
    });

    document.getElementById('wishlistClearBtn')?.addEventListener('click', () => {
      if (window.VastraWishlist) window.VastraWishlist.clear();
      syncWishlistCardButtons();
      renderWishlistDrawer();
      if (state.activeFilter && state.activeFilter.type === 'collection' && state.activeFilter.value === 'wishlist') {
        renderFilteredSection();
      }
      showToast('Cleared your wishlist.');
    });

    // Wishlist drawer item interactions
    const wlList = document.getElementById('wishlistItemsList');
    wlList?.addEventListener('change', (e) => {
      const sel = e.target.closest('[data-wl-size]');
      if (!sel || !window.VastraWishlist) return;
      const id = sel.dataset.wlSize;
      state.selectedSizes[id] = sel.value;
      window.VastraWishlist.updateSize(id, sel.value);
    });
    wlList?.addEventListener('click', (e) => {
      const removeBtn = e.target.closest('[data-wl-remove]');
      if (removeBtn && window.VastraWishlist) {
        const id = removeBtn.dataset.wlRemove;
        const item = resolveWishlistItems().find(it => String(it.id) === String(id));
        window.VastraWishlist.remove(id);
        syncWishlistCardButtons();
        renderWishlistDrawer();
        if (state.activeFilter && state.activeFilter.type === 'collection' && state.activeFilter.value === 'wishlist') {
          renderFilteredSection();
        }
        showToast(item ? `Removed ${item.name} from your wishlist.` : 'Removed item from wishlist.');
        return;
      }

      const moveBtn = e.target.closest('[data-wl-move-bag]');
      if (moveBtn) {
        const id = moveBtn.dataset.wlMoveBag;
        const item = resolveWishlistItems().find(it => String(it.id) === String(id));
        if (item) {
          const size = item.selectedSize || state.selectedSizes[id] || 'M';
          addProductToBag(item, size);
        }
        return;
      }

      const qvBtn = e.target.closest('[data-wl-qv]');
      if (qvBtn) {
        const id = qvBtn.dataset.wlQv;
        const product = state.products.find(p => String(p.id) === String(id));
        if (product) {
          closeWishlistDrawer();
          openQuickView(product);
        }
      }
    });

    // Quick-View dialog backdrop close
    const qvDialog = document.getElementById('qvDialog');
    qvDialog?.addEventListener('click', (e) => {
      if (e.target === qvDialog) qvDialog.close();
    });

    // Global click delegation for wishlist, filters, size pills, add-to-cart, quick-view
    document.addEventListener('click', (e) => {
      // 0. Wishlist heart toggle on product card (must run before Quick-View!)
      const wishBtn = e.target.closest('[data-wishlist-toggle]');
      if (wishBtn) {
        e.preventDefault();
        e.stopPropagation();
        const productId = wishBtn.dataset.wishlistToggle;
        const product = state.products.find(p => p.id === productId);
        const size = state.selectedSizes[productId] || 'M';
        if (product) {
          toggleWishlistItem(product, size, wishBtn);
        }
        return;
      }

      // 1. Size selector pill
      const sizeBtn = e.target.closest('[data-size-pick]');
      if (sizeBtn) {
        const productId = sizeBtn.dataset.sizePick;
        const sz = sizeBtn.dataset.size;
        state.selectedSizes[productId] = sz;
        document.querySelectorAll(`[data-size-pick="${CSS.escape(productId)}"]`).forEach(b => {
          const match = b.dataset.size === sz;
          b.classList.toggle('is-selected', match);
          b.setAttribute('aria-pressed', match ? 'true' : 'false');
        });
        return;
      }

      // 2. Add to Cart button on product card
      const addBtn = e.target.closest('[data-add-cart]');
      if (addBtn) {
        const productId = addBtn.dataset.addCart;
        const product = state.products.find(p => p.id === productId);
        const size = state.selectedSizes[productId] || 'M';
        if (product) {
          addProductToBag(product, size);
          addBtn.classList.add('is-added');
          addBtn.textContent = `Added (${size}) ✓`;
          setTimeout(() => {
            addBtn.classList.remove('is-added');
            addBtn.textContent = 'Add to Cart';
          }, 1400);
        }
        return;
      }

      // 3. Quick-view trigger by ID or Code
      const qvIdEl = e.target.closest('[data-open-qv]');
      if (qvIdEl) {
        const product = state.products.find(p => p.id === qvIdEl.dataset.openQv);
        if (product) openQuickView(product);
        return;
      }

      const qvCodeEl = e.target.closest('[data-open-qv-code]');
      if (qvCodeEl) {
        const code = String(qvCodeEl.dataset.openQvCode || '').toLowerCase();
        const product = state.products.find(p => p.code.toLowerCase() === code) || state.products[0];
        if (product) openQuickView(product);
        return;
      }

      // 4. Any Filter / Category / Craft / Trend / Footer Quick-Filter trigger
      const filterEl = e.target.closest('[data-filter-type]');
      if (filterEl) {
        e.preventDefault();
        applyFilter({
          type: filterEl.dataset.filterType,
          value: filterEl.dataset.filterValue,
          label: filterEl.dataset.filterLabel || filterEl.textContent.trim()
        });
      }
    });

    // Keyboard activation for clickable product media wrappers & Escape to close overlays
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        if (e.target.closest('[data-wishlist-toggle]')) return;
        const qvEl = e.target.closest('[data-open-qv][role="button"]');
        if (qvEl) {
          e.preventDefault();
          const product = state.products.find(p => p.id === qvEl.dataset.openQv);
          if (product) openQuickView(product);
        }
      } else if (e.key === 'Escape') {
        closeMegaMenu(true);
        closeWishlistDrawer();
      }
    });

    // Sync Cart & Wishlist badges live (including cross-tab & cross-device cloud updates)
    window.addEventListener('vastra-cart-updated', syncCartBadge);
    window.addEventListener('vastra-wishlist-updated', () => {
      syncWishlistCardButtons();
      renderWishlistDrawer();
      if (state.activeFilter && state.activeFilter.type === 'collection' && state.activeFilter.value === 'wishlist') {
        renderFilteredSection();
      }
    });
    window.addEventListener('vastra-wishlist-sync-changed', () => {
      renderWishlistSyncBar();
      syncAccountHeaderLink();
    });
    window.addEventListener('vastra-auth-changed', () => {
      renderWishlistSyncBar();
      syncAccountHeaderLink();
    });
    window.addEventListener('vastra-wishlist-merged', (e) => {
      const mergedCount = Number(e.detail?.mergedCount) || 0;
      if (mergedCount > 0) {
        showToast(`Synced ${mergedCount} saved ${mergedCount === 1 ? 'item' : 'items'} to your account.`);
      }
    });
    window.addEventListener('hashchange', () => {
      if (window.location.hash === '#wishlist') openWishlistDrawer();
    });
  }

  // ================= BOOTSTRAP =================
  async function boot() {
    bindGlobalEvents();
    syncCartBadge();
    syncAccountHeaderLink();
    if (window.VastraWishlist) window.VastraWishlist.syncBadges();

    try {
      const res = await fetch('/api/catalog/products');
      const data = await res.json();
      if (data.success && Array.isArray(data.products)) {
        state.products = data.products.map(normalizeProduct);
      }
    } catch (err) {
      console.error('Failed to load Vastra catalog:', err);
    }

    renderCarousels();
    renderSilhouetteGrid();
    renderCraftGrid();
    renderReviews();
    renderWishlistDrawer();

    // Honor optional URL filter params (?collection=festive-sale, ?collection=wishlist, ?fabric=Chanderi, etc.)
    const params = new URLSearchParams(window.location.search);
    const paramMap = ['collection', 'department', 'silhouette', 'fabric', 'craft', 'color', 'occasion', 'trend'];
    for (const key of paramMap) {
      const val = params.get(key);
      if (val) {
        const label = val.toLowerCase() === 'wishlist' ? 'My Wishlist' : val;
        applyFilter({ type: key, value: val, label }, false);
        break;
      }
    }

    if (window.location.hash === '#wishlist') {
      openWishlistDrawer();
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
