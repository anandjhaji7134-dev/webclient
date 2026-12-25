(function () {
    "use strict";
    var BLOCK_DATA = 68;
    var EC_BYTES = 18;
    var SIZE = 41;

    function gfMultiply(x, y) {
        var z = 0;
        while (y) {
            if (y & 1) { z ^= x; }
            x <<= 1;
            if (x & 256) { x ^= 0x11d; }
            y >>>= 1;
        }
        return z;
    }

    function generator(degree) {
        var poly = [1];
        var root = 1;
        var i;
        var j;
        for (i = 0; i < degree; i++) {
            var next = [];
            for (j = 0; j < poly.length + 1; j++) { next[j] = 0; }
            for (j = 0; j < poly.length; j++) {
                next[j] ^= poly[j];
                next[j + 1] ^= gfMultiply(poly[j], root);
            }
            poly = next;
            root = gfMultiply(root, 2);
        }
        return poly;
    }

    function reedSolomon(data) {
        var poly = generator(EC_BYTES);
        var result = data.slice();
        var i;
        var j;
        for (i = 0; i < EC_BYTES; i++) { result.push(0); }
        for (i = 0; i < data.length; i++) {
            var factor = result[i];
            if (!factor) { continue; }
            for (j = 0; j < poly.length; j++) { result[i + j] ^= gfMultiply(poly[j], factor); }
        }
        return result.slice(data.length);
    }

    function bits(value, count) {
        var out = [];
        var i;
        for (i = count - 1; i >= 0; i--) { out.push((value >>> i) & 1); }
        return out;
    }

    function codewords(text) {
        var bytes = [];
        var encoded = unescape(encodeURIComponent(text));
        var dataBits = [];
        var i;
        for (i = 0; i < encoded.length; i++) { bytes.push(encoded.charCodeAt(i)); }
        if (bytes.length > 132) { throw new Error("Pairing URL is too long for the local QR encoder."); }
        dataBits = dataBits.concat(bits(4, 4), bits(bytes.length, 8));
        for (i = 0; i < bytes.length; i++) { dataBits = dataBits.concat(bits(bytes[i], 8)); }
        dataBits = dataBits.concat(bits(0, Math.min(4, 134 * 8 - dataBits.length)));
        while (dataBits.length % 8) { dataBits.push(0); }
        var data = [];
        for (i = 0; i < dataBits.length; i += 8) {
            data.push(dataBits.slice(i, i + 8).reduce(function (n, bit) { return (n << 1) | bit; }, 0));
        }
        for (i = 0; data.length < 134; i++) { data.push(i % 2 ? 0x11 : 0xec); }
        var first = data.slice(0, BLOCK_DATA);
        var second = data.slice(BLOCK_DATA);
        var ecc1 = reedSolomon(first);
        var ecc2 = reedSolomon(second);
        var out = [];
        for (i = 0; i < BLOCK_DATA; i++) { out.push(first[i], second[i]); }
        for (i = 0; i < EC_BYTES; i++) { out.push(ecc1[i], ecc2[i]); }
        return out;
    }

    function bch(value, poly) {
        var top = 31 - Math.clz32(value);
        var polyTop = 31 - Math.clz32(poly);
        while (top >= polyTop) {
            value ^= poly << (top - polyTop);
            top = 31 - Math.clz32(value);
        }
        return value;
    }

    function mask(maskNo, row, col) {
        if (maskNo === 0) { return (row + col) % 2 === 0; }
        if (maskNo === 1) { return row % 2 === 0; }
        if (maskNo === 2) { return col % 3 === 0; }
        if (maskNo === 3) { return (row + col) % 3 === 0; }
        if (maskNo === 4) { return (Math.floor(row / 2) + Math.floor(col / 3)) % 2 === 0; }
        if (maskNo === 5) { return (row * col) % 2 + (row * col) % 3 === 0; }
        if (maskNo === 6) { return ((row * col) % 2 + (row * col) % 3) % 2 === 0; }
        return ((row + col) % 2 + (row * col) % 3) % 2 === 0;
    }

    function matrixFor(words, maskNo) {
        var matrix = [];
        var fixed = [];
        var r;
        var c;
        for (r = 0; r < SIZE; r++) {
            matrix[r] = [];
            fixed[r] = [];
            for (c = 0; c < SIZE; c++) { matrix[r][c] = false; fixed[r][c] = false; }
        }
        function set(row, col, value) {
            if (row < 0 || col < 0 || row >= SIZE || col >= SIZE) { return; }
            matrix[row][col] = !!value;
            fixed[row][col] = true;
        }
        function finder(top, left) {
            var y;
            var x;
            for (y = -1; y <= 7; y++) {
                for (x = -1; x <= 7; x++) {
                    var edge = y >= 0 && y <= 6 && x >= 0 && x <= 6 &&
                        (y === 0 || y === 6 || x === 0 || x === 6 || (y >= 2 && y <= 4 && x >= 2 && x <= 4));
                    set(top + y, left + x, edge);
                }
            }
        }
        finder(0, 0);
        finder(0, SIZE - 7);
        finder(SIZE - 7, 0);
        for (r = 8; r < SIZE - 8; r++) {
            set(6, r, r % 2 === 0);
            set(r, 6, r % 2 === 0);
        }
        for (r = -2; r <= 2; r++) {
            for (c = -2; c <= 2; c++) { set(34 + r, 34 + c, Math.max(Math.abs(r), Math.abs(c)) !== 1); }
        }
        var format = (1 << 3) | maskNo;
        format = ((format << 10) | bch(format << 10, 0x537)) ^ 0x5412;
        for (r = 0; r <= 5; r++) { set(r, 8, (format >>> r) & 1); }
        set(7, 8, (format >>> 6) & 1);
        set(8, 8, (format >>> 7) & 1);
        set(8, 7, (format >>> 8) & 1);
        for (r = 9; r < 15; r++) { set(8, 14 - r, (format >>> r) & 1); }
        for (r = 0; r < 8; r++) { set(8, SIZE - 1 - r, (format >>> r) & 1); }
        for (r = 8; r < 15; r++) { set(SIZE - 15 + r, 8, (format >>> r) & 1); }
        set(SIZE - 8, 8, true);
        var stream = [];
        words.forEach(function (word) { stream = stream.concat(bits(word, 8)); });
        var bitIndex = 0;
        var upward = true;
        for (c = SIZE - 1; c > 0; c -= 2) {
            if (c === 6) { c--; }
            for (var step = 0; step < SIZE; step++) {
                r = upward ? SIZE - 1 - step : step;
                for (var side = 0; side < 2; side++) {
                    var col = c - side;
                    if (!fixed[r][col]) {
                        var bit = bitIndex < stream.length ? stream[bitIndex++] : 0;
                        matrix[r][col] = !!(bit ^ (mask(maskNo, r, col) ? 1 : 0));
                    }
                }
            }
            upward = !upward;
        }
        return matrix;
    }

    function draw(canvas, text) {
        var matrix = matrixFor(codewords(text), 0);
        var context = canvas.getContext("2d");
        var scale = Math.floor(Math.min(canvas.width, canvas.height) / (SIZE + 8));
        var offsetX = Math.floor((canvas.width - scale * (SIZE + 8)) / 2);
        var offsetY = Math.floor((canvas.height - scale * (SIZE + 8)) / 2);
        var row;
        var col;
        context.fillStyle = "#fff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.fillStyle = "#000";
        for (row = 0; row < SIZE; row++) {
            for (col = 0; col < SIZE; col++) {
                if (matrix[row][col]) { context.fillRect(offsetX + (col + 4) * scale, offsetY + (row + 4) * scale, scale, scale); }
            }
        }
    }

    window.MegaLiteQR = { draw: draw };
}());
