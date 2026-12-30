var hideLabel = function(label) {
    label.labelObject.style.opacity = 0;
    label.labelObject.style.transition = 'opacity 0s';
};
var showLabel = function(label) {
    label.labelObject.style.opacity = 1;
    label.labelObject.style.transition = 'opacity 1s';
};
labelEngine = new labelgun.default(hideLabel, showLabel);

var id = 0;
var labels = [];
var totalMarkers = 0;

function resetLabels(markers) {
    labelEngine.reset();
    var i = 0;
    for (var j = 0; j < markers.length; j++) {
        markers[j].eachLayer(function(label){
            addLabel(label, ++i);
        });
    }
  labelEngine.update();
}

function addLabel(layer, id) {

  var label = null;

  // Try tooltip first
  if (layer.getTooltip && layer.getTooltip()) {
      label = layer.getTooltip()._source._tooltip._container;
  }
  // Fall back to divIcon
  else if (layer._icon) {
      label = layer._icon;
  }

  if (label) {

        // We need the bounding rectangle of the label itself
        var rect = label.getBoundingClientRect();

        // We convert the container coordinates (screen space) to Lat/lng
        var bottomLeft = map.containerPointToLatLng([rect.left, rect.bottom]);
        var topRight = map.containerPointToLatLng([rect.right, rect.top]);
        var boundingBox = {
          bottomLeft : [bottomLeft.lng, bottomLeft.lat],
          topRight   : [topRight.lng, topRight.lat]
        };

        // Ingest the label into labelgun itself
        labelEngine.ingestLabel(
          boundingBox,
          id,
          parseInt(Math.random() * (5 - 1) + 1), // Weight
          label,
          "Test " + id,
          false
        );

        // If the label hasn't been added to the map already
        // add it and set the added flag to true
        if (!layer.added) {
          layer.addTo(map);
          layer.added = true;
        }
  }
}

/* optimized-labels */
// Pengganti resetLabels() bawaan qgis2web. Penyebab lag sebelumnya:
//  - dipanggil puluhan kali berturut-turut (tiap layer yang muncul/hilang saat zoom),
//  - tiap label membaca getBoundingClientRect() lalu menulis DOM bergantian -> browser
//    dipaksa menghitung ulang layout ratusan kali (layout thrashing),
//  - layer yang sedang disembunyikan karena skala ikut diproses.
// Di sini: panggilan beruntun digabung jadi satu, hanya layer yang tampil diproses,
// dan semua pembacaan DOM dilakukan sekaligus sebelum penulisan.
(function () {
    var pending = null, timer = 0;

    function labelOf(layer) {
        if (layer.getTooltip && layer.getTooltip()) {
            var src = layer.getTooltip()._source;
            return src && src._tooltip ? src._tooltip._container : null;
        }
        return layer._icon || null;
    }

    function run() {
        timer = 0;
        var markers = pending;
        pending = null;
        if (!markers) return;

        if (window.__flushTooltips) window.__flushTooltips(); // pastikan posisi tooltip sudah final

        labelEngine.reset();

        var items = [], j;
        for (j = 0; j < markers.length; j++) {
            markers[j].eachLayer(function (layer) {
                if (!map.hasLayer(layer)) return; // level-zoom.js menampilkan fitur satu per satu
                var label = labelOf(layer);
                if (label) items.push({ layer: layer, label: label });
            });
        }

        // Fase baca: semua getBoundingClientRect() sekaligus (satu kali layout).
        var rects = new Array(items.length);
        for (j = 0; j < items.length; j++) rects[j] = items[j].label.getBoundingClientRect();

        // Fase hitung + tulis.
        for (j = 0; j < items.length; j++) {
            var rect = rects[j], it = items[j];
            var bottomLeft = map.containerPointToLatLng([rect.left, rect.bottom]);
            var topRight = map.containerPointToLatLng([rect.right, rect.top]);
            labelEngine.ingestLabel(
                { bottomLeft: [bottomLeft.lng, bottomLeft.lat], topRight: [topRight.lng, topRight.lat] },
                j + 1,
                parseInt(Math.random() * (5 - 1) + 1), // bobot
                it.label,
                "Test " + (j + 1),
                false
            );
            if (!it.layer.added) {
                it.layer.addTo(map);
                it.layer.added = true;
            }
        }
        labelEngine.update();
    }

    // Panggilan addLabel() per fitur memicu layout thrashing dan hasilnya selalu direset run().
    window.addLabel = function () {};

    window.resetLabels = function (markers) {
        pending = markers;
        if (timer) clearTimeout(timer);
        timer = setTimeout(run, 120);
    };
    window.resetLabels.isDebounced = true; // dikenali js/site.js agar tidak dibungkus dua kali
})();

// Leaflet memposisikan ulang SETIAP tooltip permanen pada tiap zoom dengan membaca offsetWidth/offsetHeight,
// sehingga ratusan label = ratusan kali hitung ulang layout. Di sini ukuran label diukur sekali
// (dikelompokkan, satu kali layout) lalu disimpan; zoom berikutnya hanya menulis posisi.
(function () {
    if (!window.L || !L.Tooltip || !/^1\./.test(L.version)) return;
    var proto = L.Tooltip.prototype, queue = [], raf = 0;

    function place(tip, pos) {
        var map = tip._map, c = tip._container;
        if (!map || !c) return;
        var w = c._w, h = c._h;
        var centerPoint = map.latLngToContainerPoint(map.getCenter());
        var tooltipPoint = map.layerPointToContainerPoint(pos);
        var direction = tip.options.direction;
        var offset = L.point(tip.options.offset), anchor = tip._getAnchor();
        var subX, subY;

        if (direction === 'top') { subX = w / 2; subY = h; }
        else if (direction === 'bottom') { subX = w / 2; subY = 0; }
        else if (direction === 'center') { subX = w / 2; subY = h / 2; }
        else if (direction === 'right') { subX = 0; subY = h / 2; }
        else if (direction === 'left') { subX = w; subY = h / 2; }
        else if (tooltipPoint.x < centerPoint.x) { direction = 'right'; subX = 0; subY = h / 2; }
        else { direction = 'left'; subX = w + (offset.x + anchor.x) * 2; subY = h / 2; }

        pos = pos.subtract(L.point(subX, subY, true)).add(offset).add(anchor);

        if (c._dir !== direction) {
            L.DomUtil.removeClass(c, 'leaflet-tooltip-right');
            L.DomUtil.removeClass(c, 'leaflet-tooltip-left');
            L.DomUtil.removeClass(c, 'leaflet-tooltip-top');
            L.DomUtil.removeClass(c, 'leaflet-tooltip-bottom');
            L.DomUtil.addClass(c, 'leaflet-tooltip-' + direction);
            c._dir = direction;
        }
        L.DomUtil.setPosition(c, pos);
    }

    function flush() {
        raf = 0;
        var q = queue, live = [], i, tip, c;
        queue = [];
        for (i = 0; i < q.length; i++) {
            tip = q[i];
            tip._queued = false;
            c = tip._container;
            if (c && c.isConnected && tip._map) live.push(tip);
        }
        for (i = 0; i < live.length; i++) { c = live[i]._container; c._w = c.offsetWidth; c._h = c.offsetHeight; } // hanya baca
        for (i = 0; i < live.length; i++) { place(live[i], live[i]._pos); live[i]._container.style.visibility = ''; } // hanya tulis
    }

    proto._setPosition = function (pos) {
        var c = this._container;
        if (!c) return;
        if (c._w === undefined) { // belum pernah diukur: antre, ukur bersama-sama
            this._pos = pos;
            if (!this._queued) {
                this._queued = true;
                c.style.visibility = 'hidden';
                queue.push(this);
                if (!raf) raf = requestAnimationFrame(flush);
            }
            return;
        }
        place(this, pos);
    };

    window.__flushTooltips = function () {
        if (raf) { cancelAnimationFrame(raf); raf = 0; }
        if (queue.length) flush();
    };
})();
