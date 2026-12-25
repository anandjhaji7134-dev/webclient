(function (root) {
    "use strict";

    var sbox = [];

    function gfMultiply(a, b) {
        var result = 0;
        while (b) {
            if (b & 1) { result ^= a; }
            a <<= 1;
            if (a & 256) { a ^= 0x11b; }
            b >>>= 1;
        }
        return result;
    }

    function gfPower(value, exponent) {
        var result = 1;
        while (exponent) {
            if (exponent & 1) { result = gfMultiply(result, value); }
            value = gfMultiply(value, value);
            exponent >>>= 1;
        }
        return result;
    }

    function rotateByte(value, count) {
        return ((value << count) | (value >>> (8 - count))) & 255;
    }

    function createSbox() {
        var i;
        for (i = 0; i < 256; i++) {
            var inverse = i ? gfPower(i, 254) : 0;
            sbox[i] = inverse ^ rotateByte(inverse, 1) ^ rotateByte(inverse, 2) ^
                rotateByte(inverse, 3) ^ rotateByte(inverse, 4) ^ 0x63;
        }
    }

    createSbox();

    function expandKey(key) {
        var roundKey = new Uint8Array(176);
        var i;
        var generated = 16;
        var rcon = 1;
        var temp = new Uint8Array(4);
        for (i = 0; i < 16; i++) { roundKey[i] = key[i]; }
        while (generated < roundKey.length) {
            for (i = 0; i < 4; i++) { temp[i] = roundKey[generated - 4 + i]; }
            if (generated % 16 === 0) {
                var first = temp[0];
                temp[0] = sbox[temp[1]] ^ rcon;
                temp[1] = sbox[temp[2]];
                temp[2] = sbox[temp[3]];
                temp[3] = sbox[first];
                rcon = gfMultiply(rcon, 2);
            }
            for (i = 0; i < 4; i++) {
                roundKey[generated] = roundKey[generated - 16] ^ temp[i];
                generated++;
            }
        }
        return roundKey;
    }

    function addRoundKey(state, keys, round) {
        var i;
        for (i = 0; i < 16; i++) { state[i] ^= keys[round * 16 + i]; }
    }

    function encryptExpanded(keys, input) {
        var state = new Uint8Array(input);
        var round;
        var i;
        addRoundKey(state, keys, 0);
        for (round = 1; round <= 10; round++) {
            for (i = 0; i < 16; i++) { state[i] = sbox[state[i]]; }
            var shifted = new Uint8Array(16);
            for (i = 0; i < 4; i++) {
                shifted[i * 4] = state[i * 4];
                shifted[i * 4 + 1] = state[((i + 1) % 4) * 4 + 1];
                shifted[i * 4 + 2] = state[((i + 2) % 4) * 4 + 2];
                shifted[i * 4 + 3] = state[((i + 3) % 4) * 4 + 3];
            }
            state = shifted;
            if (round < 10) {
                for (i = 0; i < 16; i += 4) {
                    var a = state[i];
                    var b = state[i + 1];
                    var c = state[i + 2];
                    var d = state[i + 3];
                    var all = a ^ b ^ c ^ d;
                    state[i] = a ^ all ^ gfMultiply(a ^ b, 2);
                    state[i + 1] = b ^ all ^ gfMultiply(b ^ c, 2);
                    state[i + 2] = c ^ all ^ gfMultiply(c ^ d, 2);
                    state[i + 3] = d ^ all ^ gfMultiply(d ^ a, 2);
                }
            }
            addRoundKey(state, keys, round);
        }
        return state;
    }

    function stringWords(value) {
        var words = [];
        var i;
        for (i = 0; i < value.length; i += 4) {
            words.push(
                ((value.charCodeAt(i) || 0) << 24) |
                ((value.charCodeAt(i + 1) || 0) << 16) |
                ((value.charCodeAt(i + 2) || 0) << 8) |
                (value.charCodeAt(i + 3) || 0)
            );
        }
        return words;
    }

    function wordsToBytes(words) {
        var bytes = new Uint8Array(words.length * 4);
        var i;
        for (i = 0; i < words.length; i++) {
            bytes[i * 4] = words[i] >>> 24;
            bytes[i * 4 + 1] = words[i] >>> 16;
            bytes[i * 4 + 2] = words[i] >>> 8;
            bytes[i * 4 + 3] = words[i];
        }
        return bytes;
    }

    function bytesToWords(bytes) {
        var padded = new Uint8Array(Math.ceil(bytes.length / 4) * 4);
        var words = [];
        var i;
        padded.set(bytes);
        for (i = 0; i < padded.length; i += 4) {
            words.push((padded[i] << 24) | (padded[i + 1] << 16) | (padded[i + 2] << 8) | padded[i + 3]);
        }
        return words;
    }

    function legacyPasswordKey(password) {
        var passwordWords = stringWords(password);
        var ciphers = [];
        var initial = new Uint32Array([0x93c467e3, 0x7db0c7a4, 0xd1be3f81, 0x0152cb56]);
        var pkey = wordsToBytes(initial);
        var offset;
        var round;
        for (offset = 0; offset < passwordWords.length; offset += 4) {
            var keyWords = [0, 0, 0, 0];
            var i;
            for (i = 0; i < 4 && offset + i < passwordWords.length; i++) { keyWords[i] = passwordWords[offset + i]; }
            ciphers.push(expandKey(wordsToBytes(keyWords)));
        }
        if (!ciphers.length) { ciphers.push(expandKey(new Uint8Array(16))); }
        for (round = 0; round < 65536; round++) {
            for (offset = 0; offset < ciphers.length; offset++) { pkey = encryptExpanded(ciphers[offset], pkey); }
        }
        return pkey;
    }

    function legacyUserHash(email, passwordKey) {
        var words = stringWords(email.toLowerCase());
        var hashWords = [0, 0, 0, 0];
        var i;
        var cipher = expandKey(passwordKey);
        var hash;
        for (i = 0; i < words.length; i++) { hashWords[i & 3] ^= words[i]; }
        hash = wordsToBytes(hashWords);
        for (i = 0; i < 16384; i++) { hash = encryptExpanded(cipher, hash); }
        return new Uint8Array([hash[0], hash[1], hash[2], hash[3], hash[8], hash[9], hash[10], hash[11]]);
    }

    function base64url(bytes) {
        var binary = "";
        var i;
        for (i = 0; i < bytes.length; i++) { binary += String.fromCharCode(bytes[i]); }
        return root.btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    }

    function fromBase64(value) {
        var raw = root.atob(value.replace(/-/g, "+").replace(/_/g, "/"));
        var bytes = new Uint8Array(raw.length);
        var i;
        for (i = 0; i < raw.length; i++) { bytes[i] = raw.charCodeAt(i); }
        return bytes;
    }

    function decodeUtf8(bytes) {
        var binary = "";
        var i;
        for (i = 0; i < bytes.length; i++) { binary += String.fromCharCode(bytes[i]); }
        try { return decodeURIComponent(escape(binary)); }
        catch (error) { return binary; }
    }

    function encodeUtf8(value) {
        var encoded = unescape(encodeURIComponent(value));
        var bytes = new Uint8Array(encoded.length);
        var i;
        for (i = 0; i < encoded.length; i++) { bytes[i] = encoded.charCodeAt(i); }
        return bytes;
    }

    function generateHashcash(token, easiness) {
        var tokenBytes = fromBase64(token);
        var tokenLength = 48;
        var prefixLength = 4;
        var copies = 262144;
        var buffer;
        var threshold;
        if (tokenBytes.length !== tokenLength) {
            return Promise.reject(new Error("MEGA returned an invalid HTTP 402 challenge."));
        }
        buffer = new Uint8Array(prefixLength + copies * tokenLength);
        for (var offset = prefixLength; offset < buffer.length; offset += tokenLength) {
            buffer.set(tokenBytes, offset);
        }
        threshold = (((easiness & 63) << 1) + 1) << ((easiness >> 6) * 7 + 3);
        function tryPrefix() {
            var index = 0;
            var digest;
            while (index < prefixLength && ++buffer[index] === 0) { index++; }
            return root.crypto.subtle.digest("SHA-256", buffer).then(function (result) {
                digest = new DataView(result);
                if (digest.getUint32(0) <= threshold) {
                    return base64url(buffer.slice(0, prefixLength));
                }
                return tryPrefix();
            });
        }
        return tryPrefix();
    }

    function hashcashProof(challenge) {
        var fields = String(challenge || "").split(":");
        var version = Number(fields[0]);
        var easiness = Number(fields[1]);
        if (fields.length !== 4 || version !== 1 || !isFinite(easiness) || easiness < 0 || easiness > 255) {
            return Promise.reject(new Error("MEGA returned an invalid HTTP 402 challenge."));
        }
        return generateHashcash(fields[3], easiness).then(function (solution) {
            return "1:" + fields[3] + ":" + solution;
        });
    }

    function requestJson(url, body, proof, attempts) {
        attempts = attempts || 0;
        if (typeof root.fetch === "function") {
            var options = {
                method: "POST",
                mode: "cors",
                credentials: "omit",
                cache: "no-store",
                body: body
            };
            if (proof) { options.headers = { "X-Hashcash": proof }; }
            return root.fetch(url, options).then(function (response) {
                if (response.status === 402 && attempts < 3) {
                    return hashcashProof(response.headers.get("X-Hashcash"))
                        .then(function (nextProof) { return requestJson(url, body, nextProof, attempts + 1); });
                }
                if (!response.ok) { throw new Error("MEGA API request failed (HTTP " + response.status + ")."); }
                return response.json();
            });
        }
        return new Promise(function (resolve, reject) {
            var xhr = new root.XMLHttpRequest();
            xhr.open("POST", url, true);
            xhr.timeout = 30000;
            if (proof) { xhr.setRequestHeader("X-Hashcash", proof); }
            xhr.onreadystatechange = function () {
                if (xhr.readyState !== 4) { return; }
                if (xhr.status === 402 && attempts < 3) {
                    hashcashProof(xhr.getResponseHeader("X-Hashcash"))
                        .then(function (nextProof) {
                            requestJson(url, body, nextProof, attempts + 1).then(resolve, reject);
                        }, reject);
                    return;
                }
                if (xhr.status < 200 || xhr.status >= 300) {
                    reject(new Error("MEGA API request failed (HTTP " + xhr.status + ")."));
                    return;
                }
                try { resolve(JSON.parse(xhr.responseText)); }
                catch (error) { reject(new Error("MEGA returned an invalid API response.")); }
            };
            xhr.onerror = function () { reject(new Error("Could not connect to MEGA. Check the TV's network connection.")); };
            xhr.ontimeout = function () { reject(new Error("MEGA login timed out. Check the TV's network connection.")); };
            xhr.send(body);
        });
    }

    function apiUrl(sid) {
        var host = root.location && root.location.hostname || "mega.nz";
        var domain = host.split(".").slice(-3).join(".");
        var language = root.lang || "en";
        var query = "id=" + String(new Date().getTime()) + Math.floor(Math.random() * 1000) +
            "&v=2&lang=" + encodeURIComponent(language) + "&domain=" + encodeURIComponent(domain) + "&wcv=0";
        if (sid) { query += "&sid=" + encodeURIComponent(sid); }
        return "https://g.api.mega.co.nz/cs?" + query;
    }

    function apiRequest(action, sid) {
        return requestJson(apiUrl(sid), JSON.stringify([action])).then(function (result) {
            var value = result && result[0];
            if (typeof value === "number" && value < 0) {
                var detail = value === -26 ? "Multi-factor authentication is required; enter your six-digit code." :
                    value === -4 ? "MEGA temporarily rate-limited this login. Wait and try again." :
                    value === -6 ? "MEGA temporarily blocked additional login attempts." :
                    "MEGA rejected the login (error " + value + "). Check the email, password, and MFA code.";
                throw new Error(detail);
            }
            if (!value || typeof value !== "object") { throw new Error("MEGA returned an invalid login response."); }
            return value;
        });
    }

    function decryptEcb(keyBytes, ciphertext) {
        if (!ciphertext.length || ciphertext.length % 16) {
            return Promise.reject(new Error("MEGA returned an invalid encrypted key."));
        }
        return root.crypto.subtle.importKey("raw", keyBytes, "AES-CBC", false, ["encrypt", "decrypt"])
            .then(function (cryptoKey) {
                var blocks = [];
                var offset;
                for (offset = 0; offset < ciphertext.length; offset += 16) { blocks.push(ciphertext.slice(offset, offset + 16)); }
                return blocks.reduce(function (promise, block) {
                    return promise.then(function (all) {
                        var padding = new Uint8Array(16);
                        padding.fill(16);
                        return root.crypto.subtle.encrypt({ name: "AES-CBC", iv: block }, cryptoKey, padding)
                            .then(function (encrypted) {
                                var extended = new Uint8Array(32);
                                extended.set(block, 0);
                                extended.set(new Uint8Array(encrypted).slice(0, 16), 16);
                                return root.crypto.subtle.decrypt({ name: "AES-CBC", iv: new Uint8Array(16) }, cryptoKey, extended);
                            })
                            .then(function (plain) {
                                all.push.apply(all, Array.prototype.slice.call(new Uint8Array(plain), 0, 16));
                                return all;
                            });
                    });
                }, Promise.resolve([])).then(function (bytes) { return new Uint8Array(bytes); });
            });
    }

    function parsePrivateKey(bytes) {
        var position = 0;
        var values = [];
        var i;
        for (i = 0; i < 4; i++) {
            if (position + 2 > bytes.length) { throw new Error("The decrypted RSA private key is truncated."); }
            var bits = bytes[position] * 256 + bytes[position + 1];
            var length = Math.ceil(bits / 8);
            position += 2;
            if (!bits || position + length > bytes.length) {
                throw new Error("The decrypted RSA private key is malformed at component " + (i + 1) + ".");
            }
            values.push(bytes.slice(position, position + length));
            position += length;
        }
        return values;
    }

    var LIMB_BITS = 15;
    var LIMB_BASE = 32768;
    var LIMB_MASK = LIMB_BASE - 1;

    function trimLimbs(value) {
        while (value.length > 1 && value[value.length - 1] === 0) { value.pop(); }
        return value;
    }

    function bytesToLimbs(bytes) {
        var result = [0];
        var i;
        var bit;
        var carry;
        for (i = 0; i < bytes.length; i++) {
            carry = bytes[i];
            for (bit = 0; bit < result.length; bit++) {
                carry += result[bit] * 256;
                result[bit] = carry & LIMB_MASK;
                carry = Math.floor(carry / LIMB_BASE);
            }
            if (carry) { result.push(carry); }
        }
        return trimLimbs(result);
    }

    function limbsToBytes(value, length) {
        var source = value.slice();
        var result = new Uint8Array(length);
        var index;
        var carry;
        var i;
        for (index = length - 1; index >= 0; index--) {
            carry = 0;
            for (i = source.length - 1; i >= 0; i--) {
                var combined = carry * LIMB_BASE + source[i];
                source[i] = Math.floor(combined / 256);
                carry = combined % 256;
            }
            result[index] = carry;
            trimLimbs(source);
        }
        if (source.length !== 1 || source[0] !== 0) { throw new Error("RSA plaintext exceeds its modulus."); }
        return result;
    }

    function compareLimbs(left, right) {
        var i;
        if (left.length !== right.length) { return left.length < right.length ? -1 : 1; }
        for (i = left.length - 1; i >= 0; i--) {
            if (left[i] !== right[i]) { return left[i] < right[i] ? -1 : 1; }
        }
        return 0;
    }

    function subtractLimbs(left, right) {
        var result = [];
        var borrow = 0;
        var i;
        for (i = 0; i < left.length; i++) {
            var value = left[i] - (right[i] || 0) - borrow;
            if (value < 0) { value += LIMB_BASE; borrow = 1; }
            else { borrow = 0; }
            result[i] = value;
        }
        return trimLimbs(result);
    }

    function doubleModulo(value, modulus) {
        var result = [];
        var carry = 0;
        var i;
        for (i = 0; i < modulus.length; i++) {
            var doubled = (value[i] || 0) * 2 + carry;
            result[i] = doubled & LIMB_MASK;
            carry = doubled >>> LIMB_BITS;
        }
        if (carry) { result.push(carry); }
        result = trimLimbs(result);
        if (compareLimbs(result, modulus) >= 0) { result = subtractLimbs(result, modulus); }
        return result;
    }

    function negativeInverse(value) {
        var candidate;
        for (candidate = 1; candidate < LIMB_BASE; candidate += 2) {
            if ((value * candidate) % LIMB_BASE === 1) { return LIMB_BASE - candidate; }
        }
        throw new Error("MEGA returned an invalid RSA modulus.");
    }

    function montgomeryMultiply(left, right, modulus, inverse, size) {
        var product = [];
        var i;
        var j;
        var carry;
        for (i = 0; i < size; i++) {
            carry = 0;
            for (j = 0; j < size; j++) {
                var multiply = (product[i + j] || 0) + (left[i] || 0) * (right[j] || 0) + carry;
                product[i + j] = multiply & LIMB_MASK;
                carry = Math.floor(multiply / LIMB_BASE);
            }
            j = i + size;
            while (carry) {
                var sum = (product[j] || 0) + carry;
                product[j] = sum & LIMB_MASK;
                carry = Math.floor(sum / LIMB_BASE);
                j++;
            }
        }
        for (i = 0; i < size; i++) {
            var factor = ((product[i] || 0) * inverse) & LIMB_MASK;
            carry = 0;
            for (j = 0; j < size; j++) {
                var reduced = (product[i + j] || 0) + factor * modulus[j] + carry;
                product[i + j] = reduced & LIMB_MASK;
                carry = Math.floor(reduced / LIMB_BASE);
            }
            j = i + size;
            while (carry) {
                var add = (product[j] || 0) + carry;
                product[j] = add & LIMB_MASK;
                carry = Math.floor(add / LIMB_BASE);
                j++;
            }
        }
        var result = trimLimbs(product.slice(size, size * 2 + 1));
        while (compareLimbs(result, modulus) >= 0) { result = subtractLimbs(result, modulus); }
        return result;
    }

    function rsaModularPower(baseBytes, exponentBytes, modulusBytes) {
        var modulus = bytesToLimbs(modulusBytes);
        var base = bytesToLimbs(baseBytes);
        var size = modulus.length;
        var inverse = negativeInverse(modulus[0]);
        var one = [1];
        var rSquared;
        var result;
        var bits;
        var i;
        if (!(modulus[0] & 1)) { throw new Error("MEGA returned an invalid RSA modulus."); }
        if (compareLimbs(base, modulus) >= 0) { throw new Error("The encrypted MEGA session is outside the RSA modulus."); }
        while (base.length < size) { base.push(0); }
        for (i = 0; i < size * LIMB_BITS; i++) { one = doubleModulo(one, modulus); }
        result = one;
        rSquared = one;
        for (i = 0; i < size * LIMB_BITS; i++) { rSquared = doubleModulo(rSquared, modulus); }
        base = montgomeryMultiply(base, rSquared, modulus, inverse, size);
        bits = exponentBytes.length * 8;
        for (i = 0; i < bits; i++) {
            result = montgomeryMultiply(result, result, modulus, inverse, size);
            var byteIndex = Math.floor(i / 8);
            var bitIndex = 7 - (i % 8);
            if ((exponentBytes[byteIndex] >> bitIndex) & 1) {
                result = montgomeryMultiply(result, base, modulus, inverse, size);
            }
        }
        return limbsToBytes(montgomeryMultiply(result, [1], modulus, inverse, size), modulusBytes.length);
    }

    function rawRsaDecrypt(ciphertext, privateKey) {
        var parts = parsePrivateKey(privateKey);
        var q = bytesToLimbs(parts[0]);
        var p = bytesToLimbs(parts[1]);
        var modulus = multiplyLimbs(p, q);
        var encrypted = fromBase64(ciphertext);
        var bitCount;
        var cipherBytes;
        var plain;
        if (encrypted.length < 3) { throw new Error("MEGA returned an invalid encrypted session."); }
        bitCount = encrypted[0] * 256 + encrypted[1];
        cipherBytes = Math.ceil(bitCount / 8);
        if (!bitCount || cipherBytes !== encrypted.length - 2) { throw new Error("MEGA returned a malformed encrypted session."); }
        if (parts[0].length < 125 || parts[1].length < 125 || parts[2].length < 250 || parts[3].length < 125) {
            throw new Error("MEGA returned an invalid RSA private key.");
        }
        plain = rsaModularPower(encrypted.slice(2), parts[2], limbsToBytes(modulus, 256));
        if (plain.length > 1 && plain[1] !== 0) {
            var padded = new Uint8Array(plain.length + 1);
            padded.set(plain, 1);
            plain = padded;
        }
        if (plain.length < 2) { throw new Error("The decrypted MEGA session is truncated."); }
        return plain.slice(2);
    }

    function multiplyLimbs(left, right) {
        var result = [];
        var i;
        var j;
        var carry;
        for (i = 0; i < left.length; i++) {
            carry = 0;
            for (j = 0; j < right.length; j++) {
                var value = (result[i + j] || 0) + left[i] * right[j] + carry;
                result[i + j] = value & LIMB_MASK;
                carry = Math.floor(value / LIMB_BASE);
            }
            j = i + right.length;
            while (carry) {
                var sum = (result[j] || 0) + carry;
                result[j] = sum & LIMB_MASK;
                carry = Math.floor(sum / LIMB_BASE);
                j++;
            }
        }
        return trimLimbs(result);
    }

    function login(email, password, pin) {
        var normalizedEmail = email.trim().toLowerCase();
        if (!normalizedEmail || !password) { return Promise.reject(new Error("Enter your MEGA email and password.")); }
        if (!root.crypto || !root.crypto.subtle) {
            return Promise.reject(new Error("This phone browser does not support the cryptography required for MEGA login."));
        }
        return apiRequest({ a: "us0", user: normalizedEmail }).then(function (account) {
            var version = Number(account.v) || 1;
            var passwordKey;
            var authHashPromise;
            if (version === 2) {
                if (!account.s) { throw new Error("MEGA did not return the password salt for this account."); }
                var salt = fromBase64(account.s);
                var passwordBytes = encodeUtf8(password);
                authHashPromise = root.crypto.subtle.importKey("raw", passwordBytes, "PBKDF2", false, ["deriveBits"])
                    .then(function (baseKey) {
                        return root.crypto.subtle.deriveBits({
                            name: "PBKDF2", hash: "SHA-512", salt: salt, iterations: 100000
                        }, baseKey, 256);
                    })
                    .then(function (derived) {
                        var bytes = new Uint8Array(derived);
                        passwordKey = bytes.slice(0, 16);
                        return base64url(bytes.slice(16, 32));
                    });
            }
            else if (version === 1) {
                passwordKey = legacyPasswordKey(password);
                authHashPromise = Promise.resolve(base64url(legacyUserHash(normalizedEmail, passwordKey)));
            }
            else {
                throw new Error("This MEGA account uses an unsupported authentication version (" + version + ").");
            }
            return authHashPromise.then(function (userHash) {
                var request = { a: "us", user: normalizedEmail, uh: userHash };
                if (pin) { request.mfa = pin; }
                return apiRequest(request);
            }).then(function (accountResult) {
                if (accountResult.tsid) {
                    throw new Error("MEGA requires account recovery before this login can continue.");
                }
                if (!accountResult.k || !accountResult.privk || !accountResult.csid || !accountResult.u) {
                    throw new Error("MEGA returned incomplete session data.");
                }
                return decryptEcb(passwordKey, fromBase64(accountResult.k)).then(function (masterKey) {
                    if (masterKey.length !== 16) { throw new Error("MEGA returned an invalid master key."); }
                    return decryptEcb(masterKey, fromBase64(accountResult.privk)).then(function (privateKey) {
                        var decryptedSession = rawRsaDecrypt(accountResult.csid, privateKey);
                        var userHandle = decodeUtf8(decryptedSession.slice(16, 27));
                        if (decryptedSession.length !== 255 || userHandle !== accountResult.u) {
                            throw new Error("The password or decrypted MEGA session did not validate.");
                        }
                        return { sid: base64url(decryptedSession.slice(0, 43)), masterKey: base64url(masterKey) };
                    });
                });
            });
        });
    }

    root.MegaLiteAuth = {
        login: login,
        request: apiRequest,
        _test: {
            encryptBlock: function (key, block) { return encryptExpanded(expandKey(key), block); },
            legacyPasswordKey: legacyPasswordKey,
            legacyUserHash: legacyUserHash,
            rawRsaDecrypt: rawRsaDecrypt,
            decryptEcb: decryptEcb,
            parsePrivateKey: parsePrivateKey,
            apiUrl: apiUrl,
            hashcashProof: hashcashProof
        }
    };
}(typeof window === "undefined" ? globalThis : window));
