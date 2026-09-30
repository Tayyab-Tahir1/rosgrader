/** Runs before first paint: explicit choice in localStorage wins, else the OS preference. */
export const THEME_SCRIPT = `(function(){try{var t=localStorage.getItem("rg-theme");var d=t?t==="dark":window.matchMedia("(prefers-color-scheme: dark)").matches;document.documentElement.classList.toggle("dark",d)}catch(e){}})();`;
