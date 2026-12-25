(function () {
    "use strict";
    var form = document.getElementById("pairForm");
    var status = document.getElementById("status");
    var fragment = {};

    window.location.hash.slice(1).split("&").forEach(function (part) {
        var pair = part.split("=");
        fragment[decodeURIComponent(pair[0])] = decodeURIComponent(pair.slice(1).join("="));
    });

    function decodeKey(value) {
        var raw = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
        var bytes = new Uint8Array(raw.length);
        var i;
        for (i = 0; i < raw.length; i++) { bytes[i] = raw.charCodeAt(i); }
        return bytes;
    }

    function encode(value) {
        var binary = "";
        var i;
        for (i = 0; i < value.length; i++) { binary += String.fromCharCode(value[i]); }
        return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    }

    form.onsubmit = function (event) {
        var email = document.getElementById("email").value.trim();
        var password = document.getElementById("password").value;
        var pin = document.getElementById("mfa").value.trim();
        var submit = document.getElementById("submitPair");
        var iv = new Uint8Array(12);
        event.preventDefault();
        if (!fragment.topic || !fragment.key || !window.crypto || !window.crypto.subtle) {
            status.textContent = "This phone browser cannot create a secure pairing. Use a current browser over HTTPS.";
            return;
        }
        if (!email || !password) {
            status.textContent = "Enter your MEGA email and password.";
            return;
        }
        if (!window.MegaLiteAuth) {
            status.textContent = "The local MEGA login helper failed to load.";
            return;
        }
        submit.disabled = true;
        status.textContent = "Authenticating with MEGA…";
        window.crypto.getRandomValues(iv);
        window.MegaLiteAuth.login(email, password, pin).then(function (session) {
            var plain = new TextEncoder().encode(JSON.stringify(session));
            return window.crypto.subtle.importKey("raw", decodeKey(fragment.key), "AES-GCM", false, ["encrypt"])
                .then(function (key) {
                    return window.crypto.subtle.encrypt({ name: "AES-GCM", iv: iv }, key, plain);
                })
                .then(function (ciphertext) {
                    var combined = new Uint8Array(iv.length + ciphertext.byteLength);
                    combined.set(iv, 0);
                    combined.set(new Uint8Array(ciphertext), iv.length);
                    return fetch("https://ntfy.sh/" + encodeURIComponent(fragment.topic), {
                        method: "POST",
                        headers: { "Content-Type": "text/plain" },
                        body: encode(combined),
                        mode: "cors",
                        credentials: "omit",
                        referrerPolicy: "no-referrer",
                        cache: "no-store"
                    });
                });
        })
            .then(function (response) {
                if (!response.ok) { throw new Error("The pairing service returned HTTP " + response.status); }
                form.reset();
                status.textContent = "Encrypted session sent. You can close this page.";
                window.history.replaceState(null, "", window.location.pathname);
            })
            .catch(function (error) {
                status.textContent = "Could not send the session: " + error.message;
            })
            .then(function () {
                document.getElementById("password").value = "";
                submit.disabled = false;
            });
    };
}());
