/* Cross + Compass — site behaviour: header, mobile menu, reveal-on-scroll. */
(() => {
  const root = document.documentElement;

  // Header: solid background once the page scrolls.
  const onScroll = () => root.classList.toggle('is-scrolled', window.scrollY > 24);
  onScroll();
  window.addEventListener('scroll', onScroll, { passive: true });

  // Mobile menu.
  const toggle = document.querySelector('[data-nav-toggle]');
  const panel = document.querySelector('[data-mobile-nav]');
  const label = document.querySelector('[data-nav-label]');
  if (toggle && panel) {
    const setOpen = (open) => {
      root.classList.toggle('nav-open', open);
      toggle.setAttribute('aria-expanded', String(open));
      if (label) label.textContent = open ? 'Close Menu' : 'Open Menu';
      if (open) {
        panel.removeAttribute('inert');
        // Wait a frame so the panel is rendered visible before moving focus into it.
        requestAnimationFrame(() => requestAnimationFrame(() => panel.querySelector('a')?.focus({ preventScroll: true })));
      } else {
        panel.setAttribute('inert', '');
      }
    };
    toggle.addEventListener('click', () => setOpen(!root.classList.contains('nav-open')));
    panel.addEventListener('click', (e) => { if (e.target.closest('a')) setOpen(false); });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && root.classList.contains('nav-open')) { setOpen(false); toggle.focus(); }
    });
    window.matchMedia('(min-width: 1181px)').addEventListener('change', (e) => { if (e.matches) setOpen(false); });
  }

  // Reveal elements as they scroll into view. Content stays visible if this
  // script never runs; anything already on screen is shown immediately.
  const items = [...document.querySelectorAll('.reveal')];
  if ('IntersectionObserver' in window && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const below = items.filter((el) => el.getBoundingClientRect().top > window.innerHeight * 0.92);
    items.forEach((el) => { if (!below.includes(el)) el.classList.add('is-visible'); });
    root.classList.add('reveal-ready');
    const io = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) { entry.target.classList.add('is-visible'); io.unobserve(entry.target); }
      }
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
    below.forEach((el) => io.observe(el));
  }

  // Opening an FAQ via a #hash link (or deep link) expands it.
  const openFromHash = () => {
    const target = location.hash && document.getElementById(location.hash.slice(1));
    if (target && target.tagName === 'DETAILS') target.open = true;
  };
  openFromHash();
  window.addEventListener('hashchange', openFromHash);
})();
