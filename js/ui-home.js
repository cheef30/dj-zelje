// js/ui-home.js — početna: „Pogledaj demo” otvara TV u novom tabu i DJ panel (demo) u ovom.
const btn = document.getElementById('demo-btn');
if (btn) {
  btn.addEventListener('click', (e) => {
    e.preventDefault();
    // Jedan novi tab po kliku (pregledači blokiraju više iskačućih prozora odjednom).
    window.open('./tv.html?demo=1', '_blank');
    location.href = './dj.html?demo=1';
  });
}
