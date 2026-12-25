const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const vm = require("node:vm");

require("../webos-lite/mega-auth.js");
const megaAuth = globalThis.MegaLiteAuth;

function base64url(value) {
    return Buffer.from(value).toString("base64url");
}

function fromBase64url(value) {
    return Buffer.from(value, "base64url");
}

function integerFromBytes(value) {
    return BigInt("0x" + Buffer.from(value).toString("hex"));
}

function integerToBytes(value) {
    let hex = value.toString(16);
    if (hex.length % 2) { hex = "0" + hex; }
    return Buffer.from(hex, "hex");
}

function inverse(value, modulus) {
    let [oldR, r] = [value, modulus];
    let [oldS, s] = [1n, 0n];
    while (r) {
        const quotient = oldR / r;
        [oldR, r] = [r, oldR - quotient * r];
        [oldS, s] = [s, oldS - quotient * s];
    }
    return (oldS % modulus + modulus) % modulus;
}

function mpi(value) {
    const bytes = Buffer.isBuffer(value) ? value : integerToBytes(value);
    const bits = (bytes.length - 1) * 8 + 32 - Math.clz32(bytes[0]);
    return Buffer.concat([Buffer.from([bits >> 8, bits & 255]), bytes]);
}

function aesEncrypt(key, plaintext) {
    const cipher = crypto.createCipheriv("aes-128-ecb", key, null);
    cipher.setAutoPadding(false);
    return Buffer.concat([cipher.update(plaintext), cipher.final()]);
}

function buildEncryptedPrivateKey(jwk) {
    const q = fromBase64url(jwk.q);
    const p = fromBase64url(jwk.p);
    const d = fromBase64url(jwk.d);
    const u = integerToBytes(inverse(integerFromBytes(q), integerFromBytes(p)));
    const fields = [q, p, d, u];
    let encoded = Buffer.concat(fields.map(mpi));
    while (encoded.length % 16) { encoded = Buffer.concat([encoded, Buffer.from([0])]); }
    return encoded;
}

async function loginUsingFixture(version, fixture) {
    const originalFetch = globalThis.fetch;
    let sawAuthentication = false;
    globalThis.fetch = async function (url, options) {
        assert.match(url, /^https:\/\/g\.api\.mega\.co\.nz\/cs\?id=\d+&v=2&lang=en&domain=mega\.nz&wcv=0$/);
        assert.equal(options.method, "POST");
        assert.equal(Object.prototype.hasOwnProperty.call(options, "headers"), false);
        const action = JSON.parse(options.body)[0];
        if (action.a === "us0") {
            return { ok: true, json: async function () { return [{ v: version, s: base64url(fixture.salt) }]; } };
        }
        assert.equal(action.a, "us");
        sawAuthentication = true;
        if (version === 2) {
            assert.equal(action.uh, base64url(fixture.derivedKey.slice(16, 32)));
        }
        else {
            assert.equal(action.uh, base64url(megaAuth._test.legacyUserHash(fixture.email, fixture.passwordKey)));
        }
        return {
            ok: true,
            json: async function () {
                return [{
                    u: fixture.userHandle,
                    k: base64url(aesEncrypt(version === 2 ? fixture.derivedKey.slice(0, 16) : fixture.passwordKey, fixture.masterKey)),
                    privk: base64url(fixture.privateKey),
                    csid: base64url(fixture.sessionMpi)
                }];
            }
        };
    };
    try {
        const result = await megaAuth.login(fixture.email, fixture.password, "");
        assert.equal(sawAuthentication, true);
        assert.equal(result.sid, base64url(fixture.session.slice(0, 43)));
        assert.equal(result.masterKey, base64url(fixture.masterKey));
    }
    finally {
        globalThis.fetch = originalFetch;
    }
}

async function loginUsingLegacyBrowser(version, fixture) {
    const responses = function (action) {
        if (action.a === "us0") {
            return [{ v: version, s: base64url(fixture.salt) }];
        }
        assert.equal(action.a, "us");
        return [{
            u: fixture.userHandle,
            k: base64url(aesEncrypt(version === 2 ? fixture.derivedKey.slice(0, 16) : fixture.passwordKey, fixture.masterKey)),
            privk: base64url(fixture.privateKey),
            csid: base64url(fixture.sessionMpi)
        }];
    };
    function XMLHttpRequest() {}
    XMLHttpRequest.prototype.open = function (method, url) {
        assert.equal(method, "POST");
        assert.match(url, /^https:\/\/g\.api\.mega\.co\.nz\/cs\?id=\d+&v=2&lang=en&domain=mega\.nz&wcv=0$/);
    };
    XMLHttpRequest.prototype.setRequestHeader = function () {
        assert.fail("MEGA requests must not set custom headers");
    };
    XMLHttpRequest.prototype.send = function (body) {
        const action = JSON.parse(body)[0];
        const xhr = this;
        setTimeout(function () {
            xhr.status = 200;
            xhr.readyState = 4;
            xhr.responseText = JSON.stringify(responses(action));
            xhr.onreadystatechange();
        }, 0);
    };
    const context = {
        BigInt: undefined,
        Uint8Array: Uint8Array,
        Uint32Array: Uint32Array,
        ArrayBuffer: ArrayBuffer,
        Promise: Promise,
        Math: Math,
        Date: Date,
        JSON: JSON,
        escape: escape,
        encodeURIComponent: encodeURIComponent,
        decodeURIComponent: decodeURIComponent,
        setTimeout: setTimeout,
        crypto: crypto.webcrypto,
        XMLHttpRequest: XMLHttpRequest,
        btoa: function (value) { return Buffer.from(value, "binary").toString("base64"); },
        atob: function (value) { return Buffer.from(value, "base64").toString("binary"); }
    };
    vm.runInNewContext(fs.readFileSync(require.resolve("../webos-lite/mega-auth.js"), "utf8"), context);
    const result = await context.MegaLiteAuth.login(fixture.email, fixture.password, "");
    assert.equal(result.sid, base64url(fixture.session.slice(0, 43)));
    assert.equal(result.masterKey, base64url(fixture.masterKey));
}

async function testHashcashFetchRetry() {
    const originalFetch = globalThis.fetch;
    const token = crypto.randomBytes(48);
    let calls = 0;
    globalThis.fetch = async function (url, options) {
        calls++;
        assert.match(url, /^https:\/\/g\.api\.mega\.co\.nz\/cs\?id=\d+&v=2&lang=en&domain=mega\.nz&wcv=0$/);
        assert.equal(options.method, "POST");
        if (calls === 1) {
            assert.equal(Object.prototype.hasOwnProperty.call(options, "headers"), false);
            return {
                status: 402,
                headers: { get: function (name) {
                    assert.equal(name, "X-Hashcash");
                    return "1:255:reserved:" + base64url(token);
                } }
            };
        }
        assert.match(options.headers["X-Hashcash"], /^1:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/);
        return { status: 200, ok: true, json: async function () { return [{ ok: true }]; } };
    };
    try {
        const result = await megaAuth.request({ a: "test" });
        assert.deepEqual(result, { ok: true });
        assert.equal(calls, 2);
    }
    finally { globalThis.fetch = originalFetch; }
}

async function testHashcashLegacyXhrRetry() {
    const token = crypto.randomBytes(48);
    let calls = 0;
    function XMLHttpRequest() { this.headers = {}; }
    XMLHttpRequest.prototype.open = function (method, url) {
        assert.equal(method, "POST");
        assert.match(url, /^https:\/\/g\.api\.mega\.co\.nz\/cs\?id=\d+&v=2&lang=en&domain=mega\.nz&wcv=0$/);
    };
    XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
        assert.equal(name, "X-Hashcash");
        this.headers[name] = value;
    };
    XMLHttpRequest.prototype.getResponseHeader = function (name) {
        assert.equal(name, "X-Hashcash");
        return "1:255:reserved:" + base64url(token);
    };
    XMLHttpRequest.prototype.send = function () {
        const xhr = this;
        calls++;
        setTimeout(function () {
            xhr.status = calls === 1 ? 402 : 200;
            xhr.readyState = 4;
            xhr.responseText = JSON.stringify([{ ok: true }]);
            xhr.onreadystatechange();
        }, 0);
    };
    const context = {
        BigInt: undefined,
        Uint8Array: Uint8Array,
        Uint32Array: Uint32Array,
        ArrayBuffer: ArrayBuffer,
        Promise: Promise,
        Math: Math,
        Date: Date,
        JSON: JSON,
        escape: escape,
        encodeURIComponent: encodeURIComponent,
        decodeURIComponent: decodeURIComponent,
        setTimeout: setTimeout,
        crypto: crypto.webcrypto,
        XMLHttpRequest: XMLHttpRequest,
        btoa: function (value) { return Buffer.from(value, "binary").toString("base64"); },
        atob: function (value) { return Buffer.from(value, "base64").toString("binary"); }
    };
    vm.runInNewContext(fs.readFileSync(require.resolve("../webos-lite/mega-auth.js"), "utf8"), context);
    const result = await context.MegaLiteAuth.request({ a: "test" });
    assert.equal(result.ok, true);
    assert.equal(calls, 2);
}

async function main() {
    const hex = function (value) { return new Uint8Array(value.match(/../g).map(function (byte) { return parseInt(byte, 16); })); };
    assert.equal(
        Buffer.from(megaAuth._test.encryptBlock(
            hex("000102030405060708090a0b0c0d0e0f"),
            hex("00112233445566778899aabbccddeeff")
        )).toString("hex"),
        "69c4e0d86a7b0430d8cdb78070b4c55a"
    );
    assert.equal(Buffer.from(megaAuth._test.legacyPasswordKey("password")).toString("hex"), "640339725e6ebd13a25f0052129f7cb1");
    const challengeToken = crypto.randomBytes(48);
    const proof = await megaAuth._test.hashcashProof("1:255:reserved:" + base64url(challengeToken));
    const proofFields = proof.split(":");
    assert.equal(proofFields.length, 3);
    assert.equal(proofFields[0], "1");
    assert.equal(proofFields[1], base64url(challengeToken));
    const proofPrefix = fromBase64url(proofFields[2]);
    assert.equal(proofPrefix.length, 4);
    const proofBuffer = Buffer.alloc(4 + 262144 * 48);
    proofPrefix.copy(proofBuffer);
    for (let offset = 4; offset < proofBuffer.length; offset += 48) {
        challengeToken.copy(proofBuffer, offset);
    }
    const proofHash = crypto.createHash("sha256").update(proofBuffer).digest();
    assert.ok(proofHash.readUInt32BE(0) <= (((255 & 63) << 1) + 1) * 16777216);
    await testHashcashFetchRetry();
    await testHashcashLegacyXhrRetry();

    const rsa = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = rsa.privateKey.export({ format: "jwk" });
    const email = "tv@example.com";
    const password = "correct horse battery staple";
    const masterKey = crypto.randomBytes(16);
    const salt = crypto.randomBytes(16);
    const derivedKey = crypto.pbkdf2Sync(password, salt, 100000, 32, "sha512");
    const userHandle = "ABCDEFGHIJK";
    const session = Buffer.alloc(255, 65);
    Buffer.from(userHandle).copy(session, 16);
    const rsaPlaintext = Buffer.concat([Buffer.from([0]), session]);
    const encryptedSession = crypto.publicEncrypt({
        key: rsa.publicKey,
        padding: crypto.constants.RSA_NO_PADDING
    }, rsaPlaintext);
    const fixture = {
        email: email,
        password: password,
        masterKey: masterKey,
        salt: salt,
        derivedKey: derivedKey,
        passwordKey: Buffer.from(megaAuth._test.legacyPasswordKey(password)),
        privateKey: aesEncrypt(masterKey, buildEncryptedPrivateKey(jwk)),
        userHandle: userHandle,
        session: session,
        sessionMpi: mpi(encryptedSession)
    };
    const decryptedPrivateKey = await megaAuth._test.decryptEcb(masterKey, fixture.privateKey);
    assert.deepEqual(Buffer.from(decryptedPrivateKey), buildEncryptedPrivateKey(jwk));
    assert.equal(megaAuth._test.parsePrivateKey(decryptedPrivateKey).length, 4);
    const encryptedMaster = aesEncrypt(derivedKey.slice(0, 16), masterKey);
    const decryptedMaster = await megaAuth._test.decryptEcb(derivedKey.slice(0, 16), encryptedMaster);
    assert.deepEqual(Buffer.from(decryptedMaster), masterKey);
    const privateFromDecryptedMaster = await megaAuth._test.decryptEcb(decryptedMaster, fixture.privateKey);
    assert.deepEqual(Buffer.from(privateFromDecryptedMaster), buildEncryptedPrivateKey(jwk));
    const oldBrowserContext = {
        BigInt: undefined,
        Uint8Array: Uint8Array,
        Uint32Array: Uint32Array,
        ArrayBuffer: ArrayBuffer,
        Promise: Promise,
        Math: Math,
        Date: Date,
        JSON: JSON,
        escape: escape,
        decodeURIComponent: decodeURIComponent,
        btoa: function (value) { return Buffer.from(value, "binary").toString("base64"); },
        atob: function (value) { return Buffer.from(value, "base64").toString("binary"); }
    };
    vm.runInNewContext(fs.readFileSync(require.resolve("../webos-lite/mega-auth.js"), "utf8"), oldBrowserContext);
    const oldBrowserPlaintext = oldBrowserContext.MegaLiteAuth._test.rawRsaDecrypt(
        base64url(fixture.sessionMpi),
        new Uint8Array(buildEncryptedPrivateKey(jwk))
    );
    assert.deepEqual(Buffer.from(oldBrowserPlaintext), fixture.session);
    await loginUsingLegacyBrowser(2, fixture);
    await loginUsingLegacyBrowser(1, fixture);
    await loginUsingFixture(2, fixture);
    await loginUsingFixture(1, fixture);
    console.log("MEGA AES, legacy password, PBKDF2, AES-ECB, and RSA session tests passed");
}

main().catch(function (error) {
    console.error(error);
    process.exitCode = 1;
});
