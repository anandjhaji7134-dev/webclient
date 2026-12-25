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

    function apiRequest(action) {
        var url = "https://g.api.mega.co.nz/cs?id=" + String(new Date().getTime()) + Math.floor(Math.random() * 1000);
        return fetch(url, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            mode: "cors",
            credentials: "omit",
            cache: "no-store",
            body: JSON.stringify([action])
        }).then(function (response) {
            if (!response.ok) { throw new Error("MEGA API request failed (HTTP " + response.status + ")."); }
            return response.json();
        }).then(function (result) {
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

    function bytesToBigInt(bytes) {
        var result = BigInt(0);
        var radix = BigInt(256);
        var i;
        for (i = 0; i < bytes.length; i++) { result = result * radix + BigInt(bytes[i]); }
        return result;
    }

    function bigIntBitLength(value) {
        var length = 0;
        while (value > BigInt(0)) {
            value >>= BigInt(1);
            length++;
        }
        return length;
    }

    function bigIntToBytes(value, length) {
        var result = new Uint8Array(length);
        var mask = BigInt(255);
        var index;
        for (index = length - 1; index >= 0 && value > BigInt(0); index--) {
            result[index] = Number(value & mask);
            value >>= BigInt(8);
        }
        if (value !== BigInt(0)) { throw new Error("RSA plaintext exceeds its modulus."); }
        return result;
    }

    function modularPower(base, exponent, modulus) {
        var result = BigInt(1);
        base %= modulus;
        while (exponent > BigInt(0)) {
            if (exponent & BigInt(1)) { result = result * base % modulus; }
            exponent >>= BigInt(1);
            if (exponent) { base = base * base % modulus; }
        }
        return result;
    }

    function rawRsaDecrypt(ciphertext, privateKey) {
        if (typeof BigInt !== "function") { throw new Error("This phone browser needs BigInt support to decrypt the MEGA session."); }
        var parts = parsePrivateKey(privateKey);
        var q = bytesToBigInt(parts[0]);
        var p = bytesToBigInt(parts[1]);
        var d = bytesToBigInt(parts[2]);
        var u = bytesToBigInt(parts[3]);
        var n = p * q;
        var encrypted = fromBase64(ciphertext);
        var bitCount;
        var cipherBytes;
        var plain;
        if (encrypted.length < 3) { throw new Error("MEGA returned an invalid encrypted session."); }
        bitCount = encrypted[0] * 256 + encrypted[1];
        cipherBytes = Math.ceil(bitCount / 8);
        if (!bitCount || cipherBytes !== encrypted.length - 2) { throw new Error("MEGA returned a malformed encrypted session."); }
        if (bigIntBitLength(p) < 1001 || bigIntBitLength(q) < 1001 || bigIntBitLength(d) < 2001 ||
                bigIntBitLength(u) < 1001 || q * u % p !== BigInt(1)) {
            throw new Error("MEGA returned an invalid RSA private key.");
        }
        var encryptedNumber = bytesToBigInt(encrypted.slice(2));
        if (encryptedNumber >= n) { throw new Error("The encrypted MEGA session is outside the RSA modulus."); }
        plain = bigIntToBytes(modularPower(encryptedNumber, d, n), Math.ceil(bigIntBitLength(n) / 8));
        if (plain.length > 1 && plain[1] !== 0) {
            var padded = new Uint8Array(plain.length + 1);
            padded.set(plain, 1);
            plain = padded;
        }
        if (plain.length < 2) { throw new Error("The decrypted MEGA session is truncated."); }
        return plain.slice(2);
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
                var passwordBytes = new TextEncoder().encode(password);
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
        _test: {
            encryptBlock: function (key, block) { return encryptExpanded(expandKey(key), block); },
            legacyPasswordKey: legacyPasswordKey,
            legacyUserHash: legacyUserHash,
            rawRsaDecrypt: rawRsaDecrypt,
            decryptEcb: decryptEcb,
            parsePrivateKey: parsePrivateKey
        }
    };
}(typeof window === "undefined" ? globalThis : window));
