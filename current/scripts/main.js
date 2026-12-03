import {config} from './config.js?v=2';
import {StoryMarker} from './storyMarker.js';
import {DetailView} from './detailView.js?v=2';
import {Layout} from './layout.js?v=3';
import {addLocateControl} from './locate.js';
import {loadSites} from './sites.js?v=3';

export class Main {
  constructor() {
    this.sites = [];
    this.markers = [];
    this.cards = [];
    this.categories = [];
    this.skipped = [];
    this.grid = document.getElementById('thumbnail-grid');
    this.detail = new DetailView();
    this.map = L.map('map', {scrollWheelZoom: true, zoomControl: true, tap: false})
      .setView(config.mapCenter, config.mapZoom);
    L.tileLayer(config.tileUrl, {maxZoom: 19, attribution: config.tileAttribution}).addTo(this.map);
    this.sel = -1;
    this.layout = new Layout(this.map, n => this.openDetail(n));
    this.layout.onDismiss = () => this.select(-1);
    addLocateControl(this.map);
  }

  async start() {
    try {
      const {sites, skipped} = await loadSites(config.sitesPath);
      this.sites = sites;
      this.skipped = skipped;
    } catch (e) {
      console.error('Could not load', config.sitesPath, e);
      this.notice('The artwork list could not be loaded. Please try again later.');
      if (location.search.includes('debug')) this.notice(String(e.message || e));
      return;
    }
    if (this.skipped.length) {
      console.warn('Skipped sites with bad coordinates:', this.skipped);
      if (location.search.includes('debug')) {
        this.notice(`Skipped sites with bad coordinates: ${this.skipped.join(', ')}`);
      }
    }
    this.categories = [...new Set(this.sites.flatMap(s => s.categories))];
    this.buildNav();
    this.sites.forEach((s, i) => {
      this.cards.push(this.addCard(i, s));
      this.markers.push(new StoryMarker(i, this.map, s, n => this.onMarker(n)));
    });
    this.fitToVisible();
    this.checkOverlaps();
    this.setActive(config.allLabel);
  }

  buildNav() {
    const ul = document.querySelector('#navbar ul');
    ul.innerHTML = '';
    [config.allLabel, ...this.categories].forEach(label => {
      const li = document.createElement('li');
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.dataset.category = label;
      b.addEventListener('click', () => this.filter(label));
      li.append(b);
      ul.append(li);
    });
  }

  filter(category) {
    this.layout.hidePreview();
    const all = category === config.allLabel;
    this.sites.forEach((s, i) => {
      const show = all || s.categories.includes(category);
      this.cards[i].hidden = !show;
      if (show) this.markers[i].marker.addTo(this.map); else this.markers[i].marker.remove();
    });
    this.fitToVisible();
    this.setActive(category);
  }

  setActive(category) {
    document.querySelectorAll('#navbar button')
      .forEach(b => b.setAttribute('aria-pressed', String(b.dataset.category === category)));
  }

  addCard(i, s) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'card';
    b.id = `thumbnail-${i}`;
    const img = document.createElement('img');
    img.className = 'thumbnail';
    img.src = s.thumbnail;
    img.style.objectPosition = s.crop;
    img.alt = '';                      // the title below names the work
    img.loading = 'lazy';
    const t = document.createElement('span');
    t.textContent = s.title;
    b.append(img, t);
    b.addEventListener('click', () => { this.select(i); this.openDetail(i, b); });
    this.grid.append(b);
    return b;
  }

  onMarker(n) {
    this.select(n);
    if (this.layout.isPhone()) this.layout.preview(this.sites[n], n);
    else this.openDetail(n);
  }

  select(i) {
    if (this.sel >= 0) this.markers[this.sel]?.setSelected(false);
    this.sel = i;
    if (i >= 0) {
      this.markers[i]?.setSelected(true);
      this.centerOn(i);
    }
  }

  // Center the selected work: the zoom buttons zoom about the map center, so an off-center dot would drift
  // out of view. On phones the preview card and peek bar cover the bottom, so aim at the visible middle.
  centerOn(i) {
    const size = this.map.getSize();
    if (!size.x || !size.y) return;                 // map is hidden (gallery view)
    const zoom = this.map.getZoom();
    const covered = this.layout.isPhone() ? config.fitPaddingBottomPhone : 0;
    const target = this.map.project(this.markers[i].getLatLng(), zoom).add([0, covered / 2]);
    this.map.setView(this.map.unproject(target, zoom), zoom, {animate: true});
  }

  fitToVisible() {
    const pts = this.markers.filter((m, i) => !this.cards[i].hidden).map(m => m.getLatLng());
    if (!pts.length) return;
    const [x, y] = config.fitPadding;
    const bottom = this.layout.isPhone() ? config.fitPaddingBottomPhone : y;
    this.map.fitBounds(pts, {paddingTopLeft: [x, y], paddingBottomRight: [x, bottom], maxZoom: 16});
  }

  // Markers closer than 20 m are hard to tap apart; report them (visible with ?debug).
  checkOverlaps() {
    const close = [];
    for (let a = 0; a < this.markers.length; a++) {
      for (let b = a + 1; b < this.markers.length; b++) {
        if (this.map.distance(this.markers[a].getLatLng(), this.markers[b].getLatLng()) < 20) {
          close.push(`${this.sites[a].title} / ${this.sites[b].title}`);
        }
      }
    }
    if (!close.length) return;
    console.warn('Markers within 20 m:', close);
    if (location.search.includes('debug')) this.notice(`Markers within 20 m: ${close.join('; ')}`);
  }

  openDetail(i, opener) { this.detail.show(this.sites[i], opener); }

  notice(text) {
    const d = document.createElement('div');
    d.className = 'notice';
    d.setAttribute('role', 'status');
    d.textContent = text;
    this.grid.before(d);
  }
}
