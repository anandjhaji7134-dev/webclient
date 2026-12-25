(function () {
    "use strict";

    var api = "https://g.api.mega.co.nz/cs";
    var appKey = "9gETCbhB";
    var state = {
        topic: "", key: "", sid: "", masterKey: "", path: [], nodes: [], root: null, currentNode: null, selected: 0,
        pairingTimer: null, pairSocket: null, streamSocket: null, audioContext: null, audioAt: 0,
        gamepadTimer: null, canvasTimer: null, navigationTimer: null, gamepadButtons: [], keyboardButtons: {},
        navigationState: {}, mediaSource: null, mediaBuffer: null, mediaRequest: null,
        mediaObjectUrl: "", mediaGeneration: 0, mediaOffset: 0, mediaNode: null, mediaElement: null
    };
    var $ = function (id) { return document.getElementById(id); };

    function message(text, kind) {
        $("notice").className = "notice" + (kind ? " " + kind : "");
        $("notice").textContent = text || "";
    }

    function request(url, options, callback) {
        var xhr = new XMLHttpRequest();
        xhr.open(options.method || "GET", url, true);
        xhr.timeout = options.timeout || 20000;
        if (options.headers) {
            Object.keys(options.headers).forEach(function (name) { xhr.setRequestHeader(name, options.headers[name]); });
        }
        xhr.onreadystatechange = function () {
            if (xhr.readyState !== 4) { return; }
            if (xhr.status < 200 || xhr.status >= 300) {
                callback(new Error("Request failed (" + xhr.status + ")"));
                return;
            }
            callback(null, xhr.responseText);
        };
        xhr.onerror = function () { callback(new Error("Network connection failed")); };
        xhr.ontimeout = function () { callback(new Error("The request timed out")); };
        xhr.send(options.body || null);
    }

    function randomBytes(size) {
        var out = new Uint8Array(size);
        if (!window.crypto || !window.crypto.getRandomValues) {
            throw new Error("This TV browser does not provide secure random numbers.");
        }
        window.crypto.getRandomValues(out);
        return out;
    }

    function base64url(bytes) {
        var binary = "";
        var i;
        for (i = 0; i < bytes.length; i++) { binary += String.fromCharCode(bytes[i]); }
        return window.btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    }

    function beginPairing() {
        var topicBytes = randomBytes(12);
        var keyBytes = randomBytes(16);
        if (state.pairSocket) { state.pairSocket.close(); state.pairSocket = null; }
        state.topic = "mega-tv-pair-" + base64url(topicBytes);
        state.key = base64url(keyBytes);
        $("tvLoginPanel").classList.add("hidden");
        $("phonePairPanel").classList.remove("hidden");
        $("pairTopic").value = state.topic;
        var url = "https://anandjhaji7134-dev.github.io/webclient/pair.html#topic=" +
            encodeURIComponent(state.topic) + "&key=" + encodeURIComponent(state.key);
        window.MegaLiteQR.draw($("pairQr"), url);
        window.MegaLiteQR.draw($("registerQr"), "https://mega.nz/register");
        listenForPair();
        if (state.pairingTimer) { window.clearTimeout(state.pairingTimer); }
        state.pairingTimer = window.setTimeout(function () {
            if (!$("phonePairPanel").classList.contains("hidden")) {
                if (state.pairSocket) { state.pairSocket.close(); state.pairSocket = null; }
                message("Pairing code expired. Create a new code to continue.", "error");
            }
        }, 300000);
    }

    function bytesFromBase64(value) {
        var raw = window.atob(value.replace(/-/g, "+").replace(/_/g, "/"));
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
        catch (ignore) { return binary; }
    }

    function encryptCbcBlock(key, iv, block) {
        return window.crypto.subtle.importKey("raw", key, "AES-CBC", false, ["encrypt"])
            .then(function (cryptoKey) {
                return window.crypto.subtle.encrypt({ name: "AES-CBC", iv: iv }, cryptoKey, block);
            });
    }

    function decryptMegaEcb(key, ciphertext) {
        var output = new Uint8Array(ciphertext.length);
        var chain = new Uint8Array(16);
        var blocks = [];
        var offset;
        for (offset = 0; offset < ciphertext.length; offset += 16) {
            blocks.push(ciphertext.slice(offset, offset + 16));
        }
        return blocks.reduce(function (promise, block, blockIndex) {
            return promise.then(function () {
                var padding = new Uint8Array(16);
                padding.fill(16);
                return encryptCbcBlock(key, block, padding).then(function (encrypted) {
                    var extended = new Uint8Array(32);
                    extended.set(block, 0);
                    extended.set(new Uint8Array(encrypted).slice(0, 16), 16);
                    return window.crypto.subtle.importKey("raw", key, "AES-CBC", false, ["decrypt"])
                        .then(function (cryptoKey) {
                            return window.crypto.subtle.decrypt({ name: "AES-CBC", iv: chain }, cryptoKey, extended);
                        })
                        .then(function (plain) {
                            var clear = new Uint8Array(plain);
                            output.set(clear.slice(0, 16), blockIndex * 16);
                        });
                });
            });
        }, Promise.resolve()).then(function () { return output; });
    }

    function decryptMegaCbc(key, ciphertext) {
        if (!ciphertext.length || ciphertext.length % 16) { return Promise.reject(new Error("Invalid encrypted MEGA attributes.")); }
        var last = ciphertext.slice(ciphertext.length - 16);
        var padding = new Uint8Array(16);
        var iv = new Uint8Array(16);
        padding.fill(16);
        return encryptCbcBlock(key, last, padding).then(function (encrypted) {
            var extended = new Uint8Array(ciphertext.length + 16);
            extended.set(ciphertext, 0);
            extended.set(new Uint8Array(encrypted).slice(0, 16), ciphertext.length);
            return window.crypto.subtle.importKey("raw", key, "AES-CBC", false, ["decrypt"])
                .then(function (cryptoKey) {
                    return window.crypto.subtle.decrypt({ name: "AES-CBC", iv: iv }, cryptoKey, extended);
                });
        }).then(function (plain) {
            return new Uint8Array(plain);
        });
    }

    function decodeNode(node) {
        var keyString = node.k && node.k.split(":").pop();
        if (!keyString || !node.at) { return Promise.resolve(node); }
        var masterKey;
        try { masterKey = bytesFromBase64(state.masterKey); }
        catch (error) { return Promise.reject(new Error("The paired MEGA master key is invalid.")); }
        return decryptMegaEcb(masterKey, bytesFromBase64(keyString)).then(function (nodeKey) {
            node.fileKey = nodeKey;
            if (!node.t && nodeKey.length >= 32) {
                node.aesKey = new Uint8Array(16);
                var index;
                for (index = 0; index < 16; index++) { node.aesKey[index] = nodeKey[index] ^ nodeKey[index + 16]; }
                node.nonce = nodeKey.slice(16, 24);
            }
            return decryptMegaCbc(nodeKey.slice(0, 16), bytesFromBase64(node.at));
        }).then(function (attributes) {
            var text = decodeUtf8(attributes).replace(/\u0000+$/g, "");
            var marker = text.indexOf("MEGA");
            if (marker !== -1) { text = text.slice(marker + 4); }
            var metadata = JSON.parse(text);
            node.name = metadata.n || node.h;
            return node;
        });
    }

    function decryptPair(value) {
        var payload;
        if (!window.crypto || !window.crypto.subtle) {
            throw new Error("Secure pairing is not supported by this TV browser.");
        }
        payload = bytesFromBase64(value);
        return window.crypto.subtle.importKey("raw", bytesFromBase64(state.key), "AES-GCM", false, ["decrypt"])
            .then(function (key) {
                return window.crypto.subtle.decrypt({ name: "AES-GCM", iv: payload.slice(0, 12) }, key, payload.slice(12));
            })
            .then(function (plain) {
                return JSON.parse(decodeURIComponent(escape(String.fromCharCode.apply(null, new Uint8Array(plain)))));
            });
    }

    function listenForPair() {
        if (!window.WebSocket) {
            message("This TV browser does not support secure pairing over WebSocket.", "error");
            return;
        }
        var socket = new WebSocket("wss://ntfy.sh/" + encodeURIComponent(state.topic) + "/ws");
        state.pairSocket = socket;
        socket.onmessage = function (event) {
            var item;
            try {
                item = JSON.parse(event.data);
                if (item.message) {
                    decryptPair(item.message).then(acceptPair).catch(function () {
                        message("The phone message could not be decrypted. Check that the pairing code is current.", "error");
                    });
                }
            }
            catch (parseError) { message("The pairing service returned an invalid message.", "error"); }
        };
        socket.onerror = function () {
            if (!$("phonePairPanel").classList.contains("hidden")) { message("Waiting for the phone pairing service…", "error"); }
        };
        socket.onclose = function () {
            if (!$("phonePairPanel").classList.contains("hidden")) { window.setTimeout(listenForPair, 1500); }
        };
    }

    function showTvLogin() {
        if (state.pairSocket) { state.pairSocket.close(); state.pairSocket = null; }
        if (state.pairingTimer) { window.clearTimeout(state.pairingTimer); state.pairingTimer = null; }
        $("phonePairPanel").classList.add("hidden");
        $("tvLoginPanel").classList.remove("hidden");
        $("tvEmail").focus();
        message("");
    }

    function loginOnTv(event) {
        var email = $("tvEmail").value;
        var password = $("tvPassword").value;
        var pin = $("tvMfa").value.replace(/\s/g, "");
        var submit = $("tvLoginSubmit");
        event.preventDefault();
        if (!window.MegaLiteAuth || typeof window.MegaLiteAuth.login !== "function") {
            message("MEGA login is unavailable. Restart the app or use phone pairing.", "error");
            return;
        }
        if (!window.crypto || !window.crypto.subtle) {
            message("This TV browser does not provide the secure cryptography required for MEGA login. Use phone pairing instead.", "error");
            return;
        }
        submit.disabled = true;
        message("Signing in securely to MEGA…", "success");
        window.MegaLiteAuth.login(email, password, pin).then(function (session) {
            acceptPair(session);
        }).catch(function (error) {
            message("MEGA sign-in failed: " + error.message, "error");
        }).then(function () {
            $("tvPassword").value = "";
            $("tvMfa").value = "";
            submit.disabled = false;
        });
    }

    function acceptPair(data) {
        if (!data || typeof data.sid !== "string" || typeof data.masterKey !== "string") {
            message("The phone sent an incomplete MEGA session. Pair again.", "error");
            return;
        }
        if (!/^[A-Za-z0-9_-]{43}$/.test(data.sid)) {
            message("The phone sent an invalid MEGA session ID.", "error");
            return;
        }
        try {
            if (bytesFromBase64(data.masterKey).length !== 16) {
                message("The phone sent an invalid MEGA master key.", "error");
                return;
            }
        }
        catch (error) {
            message("The phone sent an invalid MEGA master key.", "error");
            return;
        }
        state.sid = data.sid;
        state.masterKey = data.masterKey;
        if (state.pairSocket) { state.pairSocket.close(); state.pairSocket = null; }
        if (state.pairingTimer) { window.clearTimeout(state.pairingTimer); }
        $("signin").classList.add("hidden");
        $("drive").classList.remove("hidden");
        $("logout").classList.remove("hidden");
        message("Connected. Loading your drive…", "success");
        loadNodes();
    }

    function megaRequest(action, callback) {
        var url = api + "?id=" + String(new Date().getTime()) + "&ak=" + appKey +
            "&sid=" + encodeURIComponent(state.sid);
        request(url, { method: "POST", body: JSON.stringify([action]) }, function (err, raw) {
            var result;
            if (err) { callback(err); return; }
            try {
                result = JSON.parse(raw);
                if (typeof result[0] === "number" && result[0] < 0) {
                    callback(new Error("MEGA rejected the request (" + result[0] + "). Check the paired session."));
                    return;
                }
                callback(null, result[0]);
            }
            catch (parseError) { callback(new Error("MEGA returned an invalid response.")); }
        });
    }

    function loadNodes() {
        if (!window.crypto || !window.crypto.subtle) {
            message("This TV browser does not support the cryptography required to decrypt your MEGA drive.", "error");
            return;
        }
        megaRequest({ a: "f", c: 1 }, function (err, response) {
            var nodes;
            if (err) { message("Could not load your MEGA drive: " + err.message, "error"); return; }
            nodes = response && response.f;
            if (!nodes) { message("The MEGA response did not contain a file list.", "error"); return; }
            Promise.all(nodes.map(decodeNode)).then(function (decoded) {
                state.nodes = decoded;
                state.root = decoded.filter(function (node) { return node.t === 2; })[0] || null;
                state.path = [];
                renderNodes();
                message("Drive loaded. Select a file or folder.", "success");
            }).catch(function (decodeError) {
                message("Could not decrypt drive names: " + decodeError.message, "error");
            });
        });
    }

    function renderNodes() {
        var list = $("items");
        var current = state.path.length ? state.path[state.path.length - 1] : state.root;
        var children = state.nodes.filter(function (node) { return node.p === (current ? current.h : undefined); });
        list.innerHTML = "";
        children.forEach(function (node, index) {
            var item = document.createElement("li");
            var name = node.name || node.h;
            item.textContent = (node.t === 1 ? "[Folder] " : "[File] ") + name;
            item.tabIndex = 0;
            item.setAttribute("role", "option");
            item.onclick = function () { selectNode(node); };
            item.onfocus = function () { state.selected = index; };
            list.appendChild(item);
        });
        $("path").textContent = state.path.map(function (node) { return node.name || node.h; }).join(" / ") || "Drive";
        $("up").disabled = !state.path.length;
        state.selected = Math.min(state.selected, Math.max(0, children.length - 1));
        if (list.children.length) { list.children[state.selected].className = "selected"; }
    }

    function selectNode(node) {
        var name = node.name || "";
        if (node.t === 1) {
            state.path.push(node);
            state.selected = 0;
            renderNodes();
            return;
        }
        stopMediaStream();
        state.currentNode = node;
        $("preview").classList.remove("hidden");
        $("photo").classList.add("hidden");
        $("video").classList.add("hidden");
        $("audio").classList.add("hidden");
        $("playCloud").classList.add("hidden");
        if (/\.(jpg|jpeg|png|gif|webp)$/i.test(name)) {
            $("photo").classList.remove("hidden");
            message("Loading photo preview…", "success");
            if (node.s > 20971520) {
                message("Photo preview is limited to files under 20 MB on this TV.", "error");
                return;
            }
            downloadNode(node, function (error, blob) {
                if (error) { message("Photo preview failed: " + error.message, "error"); return; }
                $("photo").src = URL.createObjectURL(blob);
            });
        }
        else if (/\.(mp4|m4v|mov|webm)$/i.test(name)) {
            $("video").classList.remove("hidden");
            streamNode(node, $("video"), /\.webm$/i.test(name) ? "video/webm" : "video/mp4");
        }
        else if (/\.(mp3|m4a)$/i.test(name)) {
            $("audio").classList.remove("hidden");
            streamNode(node, $("audio"), /\.mp3$/i.test(name) ? "audio/mpeg" : "audio/mp4");
        }
        else if (/\.(ogg|wav)$/i.test(name)) {
            message("This audio format cannot be streamed by the TV browser.", "error");
        }
        if (/\.(iso|cso)$/i.test(name)) { $("playCloud").classList.remove("hidden"); }
    }

    function downloadNode(node, callback) {
        megaRequest({ a: "g", g: 1, n: node.h }, function (err, response) {
            if (err) { callback(err); return; }
            if (!response || !response.g) { callback(new Error("MEGA did not return a download URL.")); return; }
            var xhr = new XMLHttpRequest();
            xhr.open("GET", response.g, true);
            xhr.responseType = "arraybuffer";
            xhr.timeout = 120000;
            xhr.onload = function () {
                if (xhr.status < 200 || xhr.status >= 300) { callback(new Error("File download failed (" + xhr.status + ").")); return; }
                if (!node.aesKey || !node.nonce) { callback(new Error("The MEGA file key could not be decrypted.")); return; }
                var counter = new Uint8Array(16);
                counter.set(node.nonce, 0);
                window.crypto.subtle.importKey("raw", node.aesKey, "AES-CTR", false, ["decrypt"])
                    .then(function (key) {
                        return window.crypto.subtle.decrypt({ name: "AES-CTR", counter: counter, length: 64 }, key, xhr.response);
                    })
                    .then(function (plain) { callback(null, new Blob([plain])); })
                    .catch(function () { callback(new Error("Could not decrypt the MEGA file.")); });
            };
            xhr.onerror = function () { callback(new Error("The file server could not be reached.")); };
            xhr.ontimeout = function () { callback(new Error("The file download timed out.")); };
            xhr.send();
        });
    }

    function stopMediaStream() {
        state.mediaGeneration++;
        if (state.mediaRequest) {
            state.mediaRequest.onload = null;
            state.mediaRequest.onerror = null;
            state.mediaRequest.onabort = null;
            state.mediaRequest.abort();
            state.mediaRequest = null;
        }
        if (state.mediaElement) {
            state.mediaElement.pause();
            state.mediaElement.removeAttribute("src");
            state.mediaElement.load();
            state.mediaElement = null;
        }
        if (state.mediaObjectUrl) {
            URL.revokeObjectURL(state.mediaObjectUrl);
            state.mediaObjectUrl = "";
        }
        state.mediaSource = null;
        state.mediaBuffer = null;
        state.mediaNode = null;
        state.mediaOffset = 0;
    }

    function streamNode(node, element, mimeType) {
        var generation = ++state.mediaGeneration;
        if (!window.MediaSource || !window.MediaSource.isTypeSupported ||
                !window.MediaSource.isTypeSupported(mimeType)) {
            message("This TV browser cannot stream " + mimeType + " from MEGA.", "error");
            return;
        }
        if (!node.aesKey || !node.nonce || !node.s) {
            message("The MEGA file key or size is unavailable.", "error");
            return;
        }
        state.mediaElement = element;
        state.mediaNode = node;
        state.mediaOffset = 0;
        message("Preparing encrypted media stream…", "success");
        megaRequest({ a: "g", g: 1, n: node.h }, function (error, response) {
            if (generation !== state.mediaGeneration) { return; }
            if (error) { message("Could not open the MEGA media stream: " + error.message, "error"); return; }
            if (!response || !response.g) { message("MEGA did not return a media URL.", "error"); return; }
            state.mediaSource = new MediaSource();
            state.mediaObjectUrl = URL.createObjectURL(state.mediaSource);
            element.src = state.mediaObjectUrl;
            state.mediaSource.addEventListener("sourceopen", function () {
                if (generation !== state.mediaGeneration) { return; }
                try {
                    state.mediaBuffer = state.mediaSource.addSourceBuffer(mimeType);
                }
                catch (sourceError) {
                    message("The TV cannot decode this media format: " + sourceError.message, "error");
                    return;
                }
                state.mediaBuffer.addEventListener("updateend", function () {
                    if (generation === state.mediaGeneration) { appendMediaChunk(response.g, generation); }
                });
                element.addEventListener("timeupdate", function () {
                    if (generation === state.mediaGeneration) { appendMediaChunk(response.g, generation); }
                });
                message("Streaming decrypted media from MEGA…", "success");
                appendMediaChunk(response.g, generation);
            });
        });
    }

    function appendMediaChunk(url, generation) {
        var node = state.mediaNode;
        var buffer = state.mediaBuffer;
        var element = state.mediaElement;
        var chunkSize = 1048576;
        var start;
        var end;
        if (generation !== state.mediaGeneration || !node || !buffer || !element ||
                buffer.updating || state.mediaRequest) { return; }
        if (buffer.buffered.length && buffer.buffered.end(buffer.buffered.length - 1) - element.currentTime > 20) { return; }
        if (state.mediaOffset >= node.s) {
            if (state.mediaSource.readyState === "open") {
                try { state.mediaSource.endOfStream(); }
                catch (endError) { message("Could not finish the media stream: " + endError.message, "error"); }
            }
            return;
        }
        start = state.mediaOffset;
        end = Math.min(node.s, start + chunkSize);
        fetchMediaChunk(url, node, start, end, generation, function (error, cleartext) {
            if (generation !== state.mediaGeneration) { return; }
            if (error) { message("Media streaming failed: " + error.message, "error"); return; }
            state.mediaOffset = end;
            try { buffer.appendBuffer(cleartext); }
            catch (appendError) { message("Could not buffer MEGA media: " + appendError.message, "error"); }
        });
    }

    function fetchMediaChunk(url, node, start, end, generation, callback) {
        var alignedStart = Math.floor(start / 16) * 16;
        var counter = new Uint8Array(16);
        var block = alignedStart / 16;
        var xhr = new XMLHttpRequest();
        var keyPromise;
        var index;
        counter.set(node.nonce, 0);
        for (index = 15; index >= 8; index--) {
            counter[index] = block % 256;
            block = Math.floor(block / 256);
        }
        xhr.open("GET", url, true);
        xhr.responseType = "arraybuffer";
        xhr.timeout = 60000;
        xhr.setRequestHeader("Range", "bytes=" + alignedStart + "-" + (end - 1));
        state.mediaRequest = xhr;
        xhr.onload = function () {
            var encrypted;
            if (generation !== state.mediaGeneration) { return; }
            if (xhr.status !== 206) {
                if (state.mediaRequest === xhr) { state.mediaRequest = null; }
                callback(new Error("The file server did not honor the encrypted byte-range request (" + xhr.status + ")."));
                return;
            }
            encrypted = xhr.response;
            if (!encrypted || encrypted.byteLength !== end - alignedStart) {
                if (state.mediaRequest === xhr) { state.mediaRequest = null; }
                callback(new Error("The MEGA file server returned an incomplete byte range."));
                return;
            }
            keyPromise = window.crypto.subtle.importKey("raw", node.aesKey, "AES-CTR", false, ["decrypt"]);
            keyPromise.then(function (key) {
                return window.crypto.subtle.decrypt({ name: "AES-CTR", counter: counter, length: 64 }, key, encrypted);
            }).then(function (plain) {
                var bytes = new Uint8Array(plain);
                if (state.mediaRequest === xhr) { state.mediaRequest = null; }
                callback(null, bytes.slice(start - alignedStart, start - alignedStart + end - start));
            }).catch(function () {
                if (state.mediaRequest === xhr) { state.mediaRequest = null; }
                callback(new Error("Could not decrypt a MEGA media chunk."));
            });
        };
        xhr.onerror = function () {
            if (generation === state.mediaGeneration) {
                if (state.mediaRequest === xhr) { state.mediaRequest = null; }
                callback(new Error("The MEGA file server could not be reached."));
            }
        };
        xhr.ontimeout = function () {
            if (generation === state.mediaGeneration) {
                if (state.mediaRequest === xhr) { state.mediaRequest = null; }
                callback(new Error("The MEGA media request timed out."));
            }
        };
        xhr.onabort = function () { if (state.mediaRequest === xhr) { state.mediaRequest = null; } };
        xhr.send();
    }

    function startCloud() {
        var sessionFile = state.nodes.filter(function (node) { return node.name === ".webos-psp-session.json"; })[0];
        if (sessionFile && sessionFile.s <= 16384) {
            downloadNode(sessionFile, function (error, blob) {
                if (!error) {
                    var reader = new FileReader();
                    reader.onload = function () {
                        try { showCloud(JSON.parse(reader.result)); }
                        catch (parseError) { message("The cloud session file is invalid.", "error"); }
                    };
                    reader.readAsText(blob);
                    return;
                }
                message("Could not read .webos-psp-session.json: " + error.message, "error");
            });
            return;
        }
        var topic = window.prompt("Enter the ntfy topic shown by the Cloud PSP session workflow:");
        if (!topic) { return; }
        if (!/^[A-Za-z0-9_-]{6,128}$/.test(topic)) {
            message("The ntfy topic contains unsupported characters.", "error");
            return;
        }
        message("Waiting for the cloud session…", "success");
        if (!window.WebSocket) { message("This TV browser does not support Cloud PSP controls.", "error"); return; }
        var socket = new WebSocket("wss://ntfy.sh/" + encodeURIComponent(topic) + "/ws");
        var timeout = window.setTimeout(function () {
            socket.close();
            message("No cloud session arrived before timeout.", "error");
        }, 120000);
        socket.onmessage = function (event) {
            var notification;
            var session;
            try {
                notification = JSON.parse(event.data);
                if (!notification.message) { return; }
                session = JSON.parse(notification.message || "");
                if (!session.url || !session.token || !/^https:\/\//.test(session.url)) { return; }
                window.clearTimeout(timeout);
                socket.close();
                showCloud(session);
            }
            catch (parseError) { message("The Cloud PSP topic returned an invalid session message.", "error"); }
        };
        socket.onerror = function () {
            window.clearTimeout(timeout);
            message("Cloud session lookup failed. Check the ntfy topic and network.", "error");
        };
    }

    function showCloud(session) {
        var canvas = $("cloudScreen");
        var image = new Image();
        if (typeof session.url !== "string" ||
                !/^https:\/\/[A-Za-z0-9-]+\.trycloudflare\.com\/?$/.test(session.url) ||
                typeof session.token !== "string" || session.token.length < 32) {
            message("The cloud session URL or token is invalid.", "error");
            return;
        }
        $("preview").classList.remove("hidden");
        $("playCloud").classList.add("hidden");
        canvas.classList.remove("hidden");
        $("cloudControls").classList.remove("hidden");
        image.crossOrigin = "anonymous";
        image.src = session.url.replace(/\/$/, "") + "/stream.mjpg?token=" + encodeURIComponent(session.token);
        if (state.canvasTimer) { window.clearInterval(state.canvasTimer); }
        state.canvasTimer = window.setInterval(function () {
            if (!image.complete || !image.naturalWidth) { return; }
            try { canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height); }
            catch (drawError) { message("Cloud video is blocked by cross-origin policy.", "error"); }
        }, 33);
        image.onerror = function () { message("Cloud video disconnected.", "error"); };
        if (window.WebSocket) {
            state.streamSocket = new WebSocket(session.url.replace(/^http/, "ws").replace(/\/$/, "") +
                "/ws?token=" + encodeURIComponent(session.token));
            state.streamSocket.onopen = function () { message("Cloud PSP connected.", "success"); };
            state.streamSocket.onerror = function () { message("Cloud control connection failed.", "error"); };
            state.streamSocket.binaryType = "arraybuffer";
            state.streamSocket.onmessage = function (event) {
                if (typeof event.data === "string") { return; }
                playAudio(event.data);
            };
            if (state.gamepadTimer) { window.clearInterval(state.gamepadTimer); }
            state.gamepadTimer = window.setInterval(function () {
                var pads = navigator.getGamepads ? navigator.getGamepads() : [];
                state.gamepadButtons = [];
                var i;
                if (!state.streamSocket || state.streamSocket.readyState !== 1) { return; }
                for (i = 0; pads[0] && i < pads[0].buttons.length; i++) {
                    if (pads[0].buttons[i].pressed) { state.gamepadButtons.push(i); }
                }
                sendCloudInput();
            }, 50);
        }
    }

    function playAudio(buffer) {
        var bytes = new Int16Array(buffer);
        var left = new Float32Array(bytes.length / 2);
        var right = new Float32Array(bytes.length / 2);
        var i;
        if (!window.AudioContext && !window.webkitAudioContext) { return; }
        if (!state.audioContext) {
            state.audioContext = new (window.AudioContext || window.webkitAudioContext)();
            state.audioAt = state.audioContext.currentTime;
        }
        for (i = 0; i < bytes.length; i += 2) {
            left[i / 2] = bytes[i] / 32768;
            right[i / 2] = bytes[i + 1] / 32768;
        }
        var audio = state.audioContext.createBuffer(2, left.length, 44100);
        audio.getChannelData(0).set(left);
        audio.getChannelData(1).set(right);
        var source = state.audioContext.createBufferSource();
        source.buffer = audio;
        source.connect(state.audioContext.destination);
        state.audioAt = Math.max(state.audioAt, state.audioContext.currentTime);
        if (state.audioAt - state.audioContext.currentTime > 0.2) {
            state.audioAt = state.audioContext.currentTime;
        }
        source.start(state.audioAt);
        state.audioAt += audio.duration;
    }

    function back() {
        if (!$("preview").classList.contains("hidden")) {
            $("preview").classList.add("hidden");
            $("cloudScreen").classList.add("hidden");
            $("cloudControls").classList.add("hidden");
            stopMediaStream();
            if (state.currentNode && /\.(iso|cso)$/i.test(state.currentNode.name || "")) {
                $("playCloud").classList.remove("hidden");
            }
            if (state.streamSocket) { state.streamSocket.close(); state.streamSocket = null; }
            if (state.gamepadTimer) { window.clearInterval(state.gamepadTimer); state.gamepadTimer = null; }
            if (state.canvasTimer) { window.clearInterval(state.canvasTimer); state.canvasTimer = null; }
        }
        else if (state.path.length) {
            state.path.pop();
            state.selected = 0;
            renderNodes();
        }
    }

    function keydown(event) {
        var list = $("items");
        if (event.keyCode === 461 || event.keyCode === 8 || event.keyCode === 27) {
            back();
            event.preventDefault();
            return;
        }
        if (!$("signin").classList.contains("hidden") &&
                (event.keyCode === 38 || event.keyCode === 40)) {
            moveSignInFocus(event.keyCode === 40 ? 1 : -1);
            event.preventDefault();
            return;
        }
        if (!$("signin").classList.contains("hidden") && event.keyCode === 13) {
            if (document.activeElement && document.activeElement.tagName === "BUTTON") {
                document.activeElement.click();
            }
            else if (document.activeElement && document.activeElement.form === $("tvLoginForm")) {
                loginOnTv({ preventDefault: function () {} });
            }
            event.preventDefault();
            return;
        }
        if (state.streamSocket && state.streamSocket.readyState === 1 &&
                (event.keyCode === 13 || event.keyCode === 37 || event.keyCode === 38 ||
                    event.keyCode === 39 || event.keyCode === 40)) {
            setKeyboardButton(event.keyCode, true);
            event.preventDefault();
            return;
        }
        if (event.keyCode === 13 && $("playCloud").className.indexOf("hidden") === -1) {
            startCloud();
            event.preventDefault();
            return;
        }
        if (event.keyCode === 37 || event.keyCode === 38 || event.keyCode === 39 || event.keyCode === 40) {
            if (list.children.length) {
                state.selected = (state.selected + (event.keyCode === 40 || event.keyCode === 39 ? 1 : list.children.length - 1)) % list.children.length;
                list.children[state.selected].focus();
                list.children[state.selected].className = "selected";
            }
            event.preventDefault();
        }
        else if (event.keyCode === 13 && list.children.length) {
            list.children[state.selected].click();
            event.preventDefault();
        }
    }

    function moveSignInFocus(direction) {
        var controls = Array.prototype.slice.call(document.querySelectorAll("#signin input, #signin button")).filter(function (control) {
            var parent = control;
            while (parent && parent !== $("signin")) {
                if (parent.classList && parent.classList.contains("hidden")) { return false; }
                parent = parent.parentNode;
            }
            return !control.disabled;
        });
        var active = document.activeElement;
        var index = controls.indexOf(active);
        if (!controls.length) { return; }
        if (index < 0) { index = direction > 0 ? -1 : 0; }
        index = (index + direction + controls.length) % controls.length;
        controls[index].focus();
    }

    function sendCloudInput() {
        var buttons = state.gamepadButtons.slice();
        var keyMap = { 13: 0, 37: 14, 38: 12, 39: 15, 40: 13 };
        Object.keys(state.keyboardButtons).forEach(function (keyCode) {
            if (state.keyboardButtons[keyCode] && buttons.indexOf(keyMap[keyCode]) === -1) {
                buttons.push(keyMap[keyCode]);
            }
        });
        if (state.streamSocket && state.streamSocket.readyState === 1) {
            state.streamSocket.send(JSON.stringify({ buttons: buttons }));
        }
    }

    function setKeyboardButton(keyCode, pressed) {
        if (keyCode !== 13 && keyCode !== 37 && keyCode !== 38 && keyCode !== 39 && keyCode !== 40) { return; }
        state.keyboardButtons[keyCode] = pressed;
        sendCloudInput();
    }

    function pollPhysicalGamepad() {
        var pads = navigator.getGamepads ? navigator.getGamepads() : null;
        var pad = pads && pads.length ? pads[0] : null;
        var active = {};
        var now = new Date().getTime();
        var mappings = [
            { button: 12, code: 38, repeat: true },
            { button: 13, code: 40, repeat: true },
            { button: 14, code: 37, repeat: true },
            { button: 15, code: 39, repeat: true },
            { button: 0, code: 13, repeat: false },
            { button: 1, code: 461, repeat: false }
        ];
        var i;
        if (!pad) {
            Object.keys(state.navigationState).forEach(function (code) {
                if (Number(code) !== 461) { keyup({ keyCode: Number(code) }); }
            });
            state.navigationState = {};
            return;
        }
        for (i = 0; i < mappings.length; i++) {
            if (pad.buttons[mappings[i].button] && pad.buttons[mappings[i].button].pressed) {
                active[mappings[i].code] = mappings[i].repeat;
            }
        }
        if (pad.axes && pad.axes.length >= 2) {
            if (pad.axes[0] < -0.55) { active[37] = true; }
            if (pad.axes[0] > 0.55) { active[39] = true; }
            if (pad.axes[1] < -0.55) { active[38] = true; }
            if (pad.axes[1] > 0.55) { active[40] = true; }
        }
        Object.keys(state.navigationState).forEach(function (code) {
            if (!active[code]) {
                if (Number(code) !== 461) { keyup({ keyCode: Number(code) }); }
                delete state.navigationState[code];
            }
        });
        Object.keys(active).forEach(function (code) {
            var previous = state.navigationState[code];
            if (!previous || (active[code] && now >= previous.next)) {
                keydown({ keyCode: Number(code), preventDefault: function () {} });
                state.navigationState[code] = {
                    next: now + (previous ? 150 : 400),
                    repeat: active[code]
                };
            }
        });
    }

    function keyup(event) {
        if (event.keyCode === 13 || event.keyCode === 37 || event.keyCode === 38 ||
                event.keyCode === 39 || event.keyCode === 40) {
            setKeyboardButton(event.keyCode, false);
            if (event.preventDefault) { event.preventDefault(); }
        }
    }

    $("refreshPair").onclick = beginPairing;
    $("showPhonePairing").onclick = beginPairing;
    $("showTvLogin").onclick = showTvLogin;
    $("tvLoginForm").onsubmit = loginOnTv;
    $("up").onclick = function () { if (state.path.length) { state.path.pop(); renderNodes(); } };
    $("playCloud").onclick = startCloud;
    $("logout").onclick = function () {
        stopMediaStream();
        state.sid = "";
        state.masterKey = "";
        state.nodes = [];
        state.root = null;
        state.path = [];
        if (state.pairSocket) { state.pairSocket.close(); state.pairSocket = null; }
        $("drive").classList.add("hidden");
        $("signin").classList.remove("hidden");
        $("logout").classList.add("hidden");
        beginPairing();
    };
    document.addEventListener("keydown", keydown);
    document.addEventListener("keyup", keyup);
    window.addEventListener("load", function () {
        try {
            $("tvEmail").focus();
            state.navigationTimer = window.setInterval(pollPhysicalGamepad, 80);
        }
        catch (error) { message(error.message, "error"); }
    });
}());
