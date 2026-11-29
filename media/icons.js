// SPDX-License-Identifier: AGPL-3.0-only
// Loads VS Code's own icon font (the URL is `body[data-codicon]`, empty when the file is not
// there) with the FontFace API, so the page needs no inline style. Success sets `body.icons`;
// without the font the pages show their text badges.
(function () {
  "use strict";
  const url = document.body.dataset.codicon;
  if (!url || typeof FontFace === "undefined") return;
  const face = new FontFace("Kourier Codicon", "url(" + JSON.stringify(url) + ")");
  face.load().then(
    () => {
      document.fonts.add(face);
      document.body.classList.add("icons");
    },
    () => {},
  );
})();
