/* main.js — scripts inline del original movidos a un archivo externo (CSP: script-src 'self').
   Generado por tools/build.py preparar. Se ejecuta con `defer`. */

            document.addEventListener("DOMContentLoaded", function() {
                var lazyloadImages;
                if ("IntersectionObserver" in window) {
                    lazyloadImages = document.querySelectorAll(".lazy");
                    var imageObserver = new IntersectionObserver(function(entries, observer) {
                        entries.forEach(function(entry) {
                            if (entry.isIntersecting) {
                                var image = entry.target;
                                image.classList.remove("lazy");
                                imageObserver.unobserve(image);
                            }
                        });
                    });

                    lazyloadImages.forEach(function(image) {
                        imageObserver.observe(image);
                    });
                } else {
                    var lazyloadThrottleTimeout;
                    lazyloadImages = document.querySelectorAll(".lazy");

                    function lazyload () {
                        if(lazyloadThrottleTimeout) {
                            clearTimeout(lazyloadThrottleTimeout);
                        }

                        lazyloadThrottleTimeout = setTimeout(function() {
                            var scrollTop = window.pageYOffset;
                            lazyloadImages.forEach(function(img) {
                                if(img.offsetTop < (window.innerHeight + scrollTop)) {
                                    img.src = img.dataset.src;
                                    img.classList.remove('lazy');
                                }
                            });
                            if(lazyloadImages.length == 0) {
                                document.removeEventListener("scroll", lazyload);
                                window.removeEventListener("resize", lazyload);
                                window.removeEventListener("orientationChange", lazyload);
                            }
                        }, 20);
                    }

                    document.addEventListener("scroll", lazyload);
                    window.addEventListener("resize", lazyload);
                    window.addEventListener("orientationChange", lazyload);
                }
            })
        ;

            document.addEventListener("DOMContentLoaded", function() {

              // Nav scroll
              const nav = document.getElementById('nav');
              if (nav) window.addEventListener('scroll', () => {
                nav.classList.toggle('scrolled', window.scrollY > 50);
              });

              // Smooth scroll for anchor links — a CUSTOM animator, not scrollIntoView.
              //
              // scrollIntoView({behavior:'smooth'}) and CSS scroll-behavior are both downgraded to an
              // instant jump by the browser when the reader has "reduce motion" on. The site's choice is to
              // SOFTEN motion, not remove it, so a reduced-motion reader gets a SHORT slide instead of a
              // snap. Driving the scroll ourselves is the only way to keep a (brief) animation there.
              //
              // Delegated from the document so a guide's server-rendered table of contents and any later
              // link both work with one listener. window.scrollTo uses behavior:'instant' each frame, or
              // CSS scroll-behavior:smooth would fight the animation.
              const prefersReduced = window.matchMedia('(prefers-reduced-motion: reduce)');
              function animateScrollTo(targetY, duration) {
                const startY = window.scrollY;
                const dist = targetY - startY;
                if (duration <= 0 || Math.abs(dist) < 2) {
                  window.scrollTo({ top: targetY, behavior: 'instant' });
                  return;
                }
                const startT = performance.now();
                const ease = p => 1 - Math.pow(1 - p, 3); // easeOutCubic
                function frame(now) {
                  const p = Math.min(1, (now - startT) / duration);
                  window.scrollTo({ top: startY + dist * ease(p), behavior: 'instant' });
                  if (p < 1) requestAnimationFrame(frame);
                }
                requestAnimationFrame(frame);
              }
              document.addEventListener('click', e => {
                const a = e.target.closest('a[href^="#"]');
                if (!a || a.getAttribute('href') === '#') return;
                const t = document.querySelector(a.getAttribute('href'));
                // No target ⇒ leave the click alone. Swallowing it makes a typo'd anchor look like a
                // dead page instead of doing what the browser would have done.
                if (!t) return;
                e.preventDefault();
                // Land the target below the fixed nav — the same offset scroll-padding-top uses for a cold
                // load (--anchor-offset, read off scroll-padding-top rather than duplicated here).
                const offset = parseInt(getComputedStyle(document.documentElement).scrollPaddingTop) || 88;
                const targetY = Math.max(0, t.getBoundingClientRect().top + window.scrollY - offset);
                // Soften under reduced motion (a quick slide), full length otherwise.
                animateScrollTo(targetY, prefersReduced.matches ? 220 : 480);
                // So the address bar holds the section — "copy a link to this chapter" is the whole
                // point of a table of contents, and preventDefault() alone would never write the hash.
                history.pushState(null, '', a.getAttribute('href'));
                // Move the caret too, or a keyboard user's next Tab resumes from wherever they were and
                // a screen reader never announces that anything happened.
                if (!t.hasAttribute('tabindex')) t.setAttribute('tabindex', '-1');
                t.focus({ preventScroll: true });
              });

              // Scroll reveal.
              //
              // threshold 0, NOT 0.1: an article body (a long guide) is far taller than the viewport, so
              // its visible fraction never reaches 10% and a 0.1 threshold would leave the whole post
              // invisible forever. 0 fires the moment any part enters — which is what "reveal on scroll"
              // means — so a tall body reveals as soon as it is on screen.
              const io = new IntersectionObserver((entries) => {
                entries.forEach((e, i) => {
                  if (e.isIntersecting) {
                    setTimeout(() => e.target.classList.add('vis'), i * 80);
                    io.unobserve(e.target);
                  }
                });
              }, { threshold: 0 });
              document.querySelectorAll('.reveal').forEach(el => io.observe(el));
            })
        ;

        // Collapse the contents on a narrow viewport, where the sidebar is not a sidebar. Runs once at
        // parse time rather than on resize: this is the initial state, and a reader who opens it should
        // not have it shut again because they rotated their phone.
        (function () {
          var d = document.querySelector('details.guide-toc');
          if (d && window.matchMedia('(max-width: 900px)').matches) d.open = false;

          // Open the H3 fold that holds the current #hash, so a shared link to an H4 shows its row in
          // the contents. An enhancement only: with scripting off the folds still open by hand.
          //
          // hashchange alone is NOT enough: the site's smooth-scroll handler (layout/head.templ) takes
          // every in-page link click with preventDefault + history.pushState, and neither fires
          // hashchange. So a click on an H3 link opens its fold here directly (open, never toggle: a
          // second click on the same section should not hide its rows), and popstate covers back/forward.
          //
          // A link's fold is the one it sits IN (an H4) or the one right after it (the H3 the fold hangs
          // from).
          function foldOf(a) {
            var next = a.nextElementSibling;
            if (next && next.classList.contains('guide-toc-fold')) return next;
            return a.closest('.guide-toc-fold');
          }
          function openFoldForHash() {
            if (!d || !location.hash) return;
            var href;
            try { href = '#' + decodeURIComponent(location.hash.slice(1)); } catch (e) { return; }
            var links = d.querySelectorAll('a');
            for (var i = 0; i < links.length; i++) {
              if (links[i].getAttribute('href') === href) {
                var f = foldOf(links[i]);
                if (f) f.open = true;
                return;
              }
            }
          }
          openFoldForHash();
          window.addEventListener('hashchange', openFoldForHash);
          window.addEventListener('popstate', openFoldForHash);
          if (d) d.addEventListener('click', function (e) {
            var a = e.target.closest('a');
            var f = a && foldOf(a);
            if (f) f.open = true;
          });
        })();
    ;
