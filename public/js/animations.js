/**
 * SnapCart 2.0 — Scroll-Driven Storytelling & Micro-Interaction Controller
 * Uses GSAP + ScrollTrigger when available, with GPU-friendly CSS fallback.
 */
export function initScrollAnimations() {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

  if (typeof window.gsap !== 'undefined' && typeof window.ScrollTrigger !== 'undefined') {
    const { gsap, ScrollTrigger } = window;
    gsap.registerPlugin(ScrollTrigger);

    // Hero entrance
    gsap.from('.hero-stagger', {
      y: 26,
      opacity: 0,
      duration: 0.75,
      stagger: 0.09,
      ease: 'power3.out',
      clearProps: 'transform,opacity',
    });

    // Section scroll-triggered reveals (never hides products permanently)
    document.querySelectorAll('.sc-section-anim').forEach((sec) => {
      gsap.from(sec, {
        y: 28,
        opacity: 0.85,
        duration: 0.65,
        ease: 'power2.out',
        clearProps: 'transform,opacity',
        scrollTrigger: {
          trigger: sec,
          start: 'top 88%',
          once: true,
        },
      });
    });
  }
}

export function bindMagneticButtons() {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  if (window.matchMedia('(pointer: coarse)').matches) return;

  document.querySelectorAll('.btn-magnetic').forEach((btn) => {
    if (btn.dataset.magBound) return;
    btn.dataset.magBound = '1';
    btn.addEventListener('pointermove', (e) => {
      const r = btn.getBoundingClientRect();
      const dx = (e.clientX - r.left - r.width / 2) * 0.16;
      const dy = (e.clientY - r.top - r.height / 2) * 0.16;
      btn.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)`;
    });
    btn.addEventListener('pointerleave', () => {
      btn.style.transform = '';
    });
  });
}
