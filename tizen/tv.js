// SPDX-License-Identifier: GPL-3.0-or-later
/* Tizen TV glue for the ScummVM WebAssembly build. Loaded before scummvm.js. */

// http-fs.cpp reads game files with response.bytes(), which only exists since Chrome 132.
if (!Response.prototype.bytes) {
	Response.prototype.bytes = function () {
		return this.arrayBuffer().then(function (buffer) { return new Uint8Array(buffer); });
	};
}

// Inside a .wgt the page is file:///opt/usr/apps/<pkg>/res/wgt/index.html.
// ScummVM asks for root-absolute URLs (/data/...), and Chromium may refuse fetch() on file://,
// so root paths are rebased onto the app folder and failed fetches are retried with XHR.
if (location.protocol === 'file:') {
	(function () {
		// Resolved by URL so a '/' inside the #hash (ScummVM command-line arguments) is not taken as a folder.
		var APP_BASE = new URL('./', location.href).href;
		var nativeFetch = window.fetch.bind(window);

		function xhrFetch(url) {
			return new Promise(function (resolve, reject) {
				var xhr = new XMLHttpRequest();
				xhr.open('GET', url);
				xhr.responseType = 'arraybuffer';
				// file:// XHR reports status 0 on success, and Response refuses status 0.
				xhr.onload = function () { resolve(new Response(xhr.response, { status: xhr.status || 200 })); };
				xhr.onerror = function () { reject(new TypeError('Failed to load ' + url)); };
				xhr.send();
			});
		}

		window.fetch = function (input, init) {
			var url = input instanceof Request ? input.url : String(input);
			if (url.charAt(0) === '/' && url.charAt(1) !== '/') {
				url = APP_BASE + url.slice(1);
			}
			return nativeFetch(url, init).catch(function () { return xhrFetch(url); });
		};
	})();
}

// Remote control → mouse and ScummVM keys, built for the small Smart Remote (arrows, OK, Back, Play/Pause, CH+/−).
// Arrows always move ScummVM's cursor. Every other remote button runs the actions picked for it under
// TV settings → Remote buttons, one for a tap, one for a hold and one for two taps; DEFAULT_BINDINGS is the
// map before any change. A USB keyboard switches arrows and OK back to plain keys.
(function () {
	// Cursor tuning, in screen pixels; adjust on the real TV.
	// A tap moves one step; holding waits HOLD_DELAY, then glides and accelerates like key repeat.
	var CURSOR_TAP_STEP = 4;
	var CURSOR_HOLD_DELAY_MS = 200;
	var CURSOR_SPEED_START = 2;
	var CURSOR_SPEED_MAX = 22;
	var CURSOR_ACCEL_MS = 1200;
	// Multiplies the glide speed; picked in TV settings and kept across restarts.
	var CURSOR_SPEED_FACTORS = { Slow: 0.5, Normal: 1, Fast: 1.6 };
	var CURSOR_SPEED_STORAGE_KEY = 'scummvm-cursor-speed';

	// How long a button must be held to count as a hold instead of a tap.
	var HOLD_MS = 800;
	// A second tap within this time counts as two taps, so a button with a two-tap action runs its tap action this late.
	var DOUBLE_TAP_MS = 400;
	var MODIFIER_RELEASE_DELAY_MS = 100;
	var BINDINGS_STORAGE_KEY = 'scummvm-remote-bindings';

	var KEY_OK = 13;
	var ARROW_DIRECTIONS = { 37: [-1, 0], 38: [0, -1], 39: [1, 0], 40: [0, 1] };
	// The TV keeps a long press of Play/Pause for its own "About this TV" menu, so its hold never reaches the app.
	var REMOTE_BUTTONS = [
		{ code: KEY_OK, name: 'OK' },
		{ code: 10252, name: 'Play/Pause' },
		{ code: 10009, name: 'Back' },
		{ code: 427, name: 'CH+' },
		{ code: 428, name: 'CH−' },
		{ code: 403, name: 'Red' },
		{ code: 404, name: 'Green' },
		{ code: 405, name: 'Yellow' },
		{ code: 406, name: 'Blue' }
	];
	var GESTURES = ['tap', 'hold', 'twice'];

	var SCUMMVM_MENU = { key: 'F5', code: 'F5', ctrl: true };
	var VIRTUAL_KEYBOARD = { key: 'F7', code: 'F7', ctrl: true };
	// SDL turns the BrowserBack code into AC_BACK, which the keymap patch binds to skip / close.
	var AC_BACK = { key: 'BrowserBack', code: 'BrowserBack' };
	// An action either runs once (run) or holds a mouse button down while the remote button is down (button).
	// A button action drags when held, so it is only offered for a tap, and it makes the remote button ignore
	// its hold and two-tap actions.
	var ACTIONS = {
		none: { label: 'Nothing', run: function () {} },
		leftButton: { label: 'Left click (hold to drag)', button: 0 },
		rightButton: { label: 'Right click (hold to drag)', button: 2 },
		leftClick: { label: 'Left click', run: function () { clickButton(0); } },
		rightClick: { label: 'Right click', run: function () { clickButton(2); } },
		tvSettings: { label: 'TV settings', run: function () { window.openTvSettings(); } },
		scummvmMenu: { label: 'ScummVM menu', run: function () { tapForwardedKey(SCUMMVM_MENU); } },
		skipScene: { label: 'Skip scene / close menu', run: function () { tapForwardedKey(AC_BACK); } },
		skipLine: { label: 'Skip dialogue line', run: function () { tapForwardedKey({ key: '.', code: 'Period' }); } },
		virtualKeyboard: { label: 'Virtual keyboard', run: function () { tapForwardedKey(VIRTUAL_KEYBOARD); } },
		escape: { label: 'Esc key', run: function () { tapForwardedKey({ key: 'Escape', code: 'Escape' }); } },
		space: { label: 'Space key', run: function () { tapForwardedKey({ key: ' ', code: 'Space' }); } },
		enter: { label: 'Enter key', run: function () { tapForwardedKey({ key: 'Enter', code: 'Enter' }); } },
		tab: { label: 'Tab key', run: function () { tapForwardedKey({ key: 'Tab', code: 'Tab' }); } }
	};
	for (var functionKey = 1; functionKey <= 10; functionKey++) {
		ACTIONS['f' + functionKey] = { label: 'F' + functionKey + ' key', run: tapForwardedKey.bind(null, { key: 'F' + functionKey, code: 'F' + functionKey }) };
	}
	var DEFAULT_BINDINGS = {
		13: { tap: 'leftButton' },
		10252: { tap: 'rightClick', twice: 'tvSettings' },
		10009: { tap: 'skipScene', hold: 'scummvmMenu' },
		427: { tap: 'skipLine' },
		428: { tap: 'virtualKeyboard' },
		403: { tap: 'scummvmMenu' },
		404: { tap: 'rightButton' },
		405: { tap: 'tvSettings' },
		406: { tap: 'virtualKeyboard' }
	};
	var KEYBOARD_LETTER_FIRST = 65;
	var KEYBOARD_LETTER_LAST = 90;

	var cursorX = window.innerWidth / 2;
	var cursorY = window.innerHeight / 2;
	var pressedButtons = 0;
	var heldArrows = {};
	var movingSince = 0;
	var animating = false;
	// A keyboard sends the same codes as the remote for arrows and Enter; typing a letter means one is in use.
	var keyboardMode = false;
	var holdTimers = {};
	var heldLong = {};
	var doubleTapTimers = {};
	var cursorSpeed = savedCursorSpeed();
	var bindings = savedBindings();

	function savedCursorSpeed() {
		try {
			var saved = localStorage.getItem(CURSOR_SPEED_STORAGE_KEY);
			return CURSOR_SPEED_FACTORS[saved] ? saved : 'Normal';
		} catch (e) {
			return 'Normal';
		}
	}

	// Called by TV settings' "Cursor speed" item; returns the new speed's name.
	window.nextCursorSpeed = function () {
		var names = Object.keys(CURSOR_SPEED_FACTORS);
		cursorSpeed = names[(names.indexOf(cursorSpeed) + 1) % names.length];
		try {
			localStorage.setItem(CURSOR_SPEED_STORAGE_KEY, cursorSpeed);
		} catch (e) {
			console.error('could not save the cursor speed', e);
		}
		return cursorSpeed;
	};
	window.currentCursorSpeed = function () { return cursorSpeed; };

	// The saved map; a button with no saved entry keeps its default, and an unknown action counts as none.
	function savedBindings() {
		var saved = {};
		try {
			saved = JSON.parse(localStorage.getItem(BINDINGS_STORAGE_KEY)) || {};
		} catch (e) {
			console.error('could not read the remote bindings', e);
		}
		var result = {};
		REMOTE_BUTTONS.forEach(function (remoteButton) {
			var source = saved[remoteButton.code] || DEFAULT_BINDINGS[remoteButton.code];
			result[remoteButton.code] = {};
			GESTURES.forEach(function (gesture) {
				if (ACTIONS[source[gesture]]) result[remoteButton.code][gesture] = source[gesture];
			});
		});
		return result;
	}

	function saveBindings() {
		try {
			localStorage.setItem(BINDINGS_STORAGE_KEY, JSON.stringify(bindings));
		} catch (e) {
			console.error('could not save the remote bindings', e);
		}
	}

	// Read and changed by TV settings → Remote buttons in games.js.
	window.remoteBindings = {
		BUTTONS: REMOTE_BUTTONS,
		GESTURES: GESTURES,
		actionLabel: function (actionId) { return ACTIONS[actionId].label; },
		// Button actions drag while held, so only a tap can have one.
		actionsFor: function (gesture) {
			return Object.keys(ACTIONS).filter(function (actionId) {
				return gesture === 'tap' || ACTIONS[actionId].button === undefined;
			});
		},
		actionOf: function (code, gesture) { return bindings[code][gesture] || 'none'; },
		holdsMouseButton: function (code) { return ACTIONS[this.actionOf(code, 'tap')].button !== undefined; },
		// Nothing is stored as no entry: the gesture code only waits for a hold or two taps that have an action.
		bind: function (code, gesture, actionId) {
			if (actionId === 'none') delete bindings[code][gesture]; else bindings[code][gesture] = actionId;
			saveBindings();
		},
		resetToDefaults: function () {
			try {
				localStorage.removeItem(BINDINGS_STORAGE_KEY);
			} catch (e) {
				console.error('could not reset the remote bindings', e);
			}
			bindings = savedBindings();
		}
	};

	function canvas() {
		return document.getElementById('canvas');
	}

	function sendMouse(type, button) {
		canvas().dispatchEvent(new MouseEvent(type, {
			bubbles: true, cancelable: true, view: window,
			clientX: cursorX, clientY: cursorY, screenX: cursorX, screenY: cursorY,
			button: button || 0, buttons: pressedButtons
		}));
	}

	function sendKey(type, key, code) {
		window.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, key: key, code: code }));
	}

	// SDL tracks modifiers from Control key presses, not from event.ctrlKey, so Ctrl is pressed for real.
	// ScummVM reads the modifier state when it processes the key (SDL_GetModState), not when the key arrived,
	// so Ctrl stays down until ScummVM has polled at least one frame.
	function tapForwardedKey(mapping) {
		if (mapping.ctrl) sendKey('keydown', 'Control', 'ControlLeft');
		sendKey('keydown', mapping.key, mapping.code);
		sendKey('keyup', mapping.key, mapping.code);
		if (mapping.ctrl) {
			setTimeout(function () { sendKey('keyup', 'Control', 'ControlLeft'); }, MODIFIER_RELEASE_DELAY_MS);
		}
	}

	function stepCursor(dx, dy, distance) {
		cursorX = Math.max(0, Math.min(window.innerWidth - 1, cursorX + dx * distance));
		cursorY = Math.max(0, Math.min(window.innerHeight - 1, cursorY + dy * distance));
		sendMouse('mousemove');
	}

	function moveCursor(now) {
		var dx = 0, dy = 0;
		for (var keyCode in heldArrows) {
			dx += ARROW_DIRECTIONS[keyCode][0];
			dy += ARROW_DIRECTIONS[keyCode][1];
		}
		if (dx === 0 && dy === 0) {
			animating = false;
			return;
		}
		var heldFor = now - movingSince - CURSOR_HOLD_DELAY_MS;
		if (heldFor > 0) {
			var ramp = Math.min(1, heldFor / CURSOR_ACCEL_MS);
			var speed = CURSOR_SPEED_START + (CURSOR_SPEED_MAX - CURSOR_SPEED_START) * ramp;
			stepCursor(dx, dy, speed * CURSOR_SPEED_FACTORS[cursorSpeed]);
		}
		requestAnimationFrame(moveCursor);
	}

	function pressButton(button) {
		pressedButtons |= button === 2 ? 2 : 1;
		sendMouse('mousedown', button);
	}

	function releaseButton(button) {
		pressedButtons &= button === 2 ? ~2 : ~1;
		sendMouse('mouseup', button);
	}

	function clickButton(button) {
		pressButton(button);
		releaseButton(button);
	}

	function runAction(code, gesture) {
		ACTIONS[bindings[code][gesture] || 'none'].run();
	}

	function tapActionOf(code) {
		return ACTIONS[bindings[code].tap || 'none'];
	}

	// A button with only a tap action runs it at once; one with a hold or two-tap action waits to see which it was.
	function onRemoteButtonDown(code) {
		var binding = bindings[code];
		var tapAction = tapActionOf(code);
		if (tapAction.button !== undefined) {
			pressButton(tapAction.button);
		} else if (!binding.hold && !binding.twice) {
			tapAction.run();
		} else if (binding.hold) {
			heldLong[code] = false;
			holdTimers[code] = setTimeout(function () {
				heldLong[code] = true;
				runAction(code, 'hold');
			}, HOLD_MS);
		}
	}

	function onRemoteButtonUp(code) {
		var binding = bindings[code];
		var tapAction = tapActionOf(code);
		if (tapAction.button !== undefined) {
			releaseButton(tapAction.button);
			return;
		}
		if (!binding.hold && !binding.twice) return;
		clearTimeout(holdTimers[code]);
		if (heldLong[code]) {
			heldLong[code] = false;
			return;
		}
		if (!binding.twice) {
			tapAction.run();
		} else if (doubleTapTimers[code]) {
			clearTimeout(doubleTapTimers[code]);
			doubleTapTimers[code] = null;
			runAction(code, 'twice');
		} else {
			doubleTapTimers[code] = setTimeout(function () {
				doubleTapTimers[code] = null;
				tapAction.run();
			}, DOUBLE_TAP_MS);
		}
	}

	// OK is also the Enter key of a USB keyboard, so it does not switch back to remote mode.
	function isRemoteOnlyKey(code) {
		return bindings[code] !== undefined && code !== KEY_OK;
	}

	function isKeyboardLetter(code) {
		return code >= KEYBOARD_LETTER_FIRST && code <= KEYBOARD_LETTER_LAST;
	}

	function onKeyDown(event) {
		if (!event.isTrusted) return;
		var code = event.keyCode;
		if (isKeyboardLetter(code)) {
			keyboardMode = true;
		} else if (isRemoteOnlyKey(code)) {
			keyboardMode = false;
		}
		if (keyboardMode) return;

		if (ARROW_DIRECTIONS[code]) {
			if (!heldArrows[code]) {
				heldArrows[code] = true;
				stepCursor(ARROW_DIRECTIONS[code][0], ARROW_DIRECTIONS[code][1], CURSOR_TAP_STEP);
				if (!animating) {
					animating = true;
					movingSince = performance.now();
					requestAnimationFrame(moveCursor);
				}
			}
		} else if (bindings[code]) {
			// The first keydown only: auto-repeat keydowns would start another hold.
			if (!event.repeat) onRemoteButtonDown(code);
		} else {
			return;
		}
		event.preventDefault();
		event.stopImmediatePropagation();
	}

	function onKeyUp(event) {
		if (!event.isTrusted) return;
		var code = event.keyCode;
		if (keyboardMode) return;

		if (ARROW_DIRECTIONS[code]) {
			delete heldArrows[code];
		} else if (bindings[code]) {
			onRemoteButtonUp(code);
		} else {
			return;
		}
		event.preventDefault();
		event.stopImmediatePropagation();
	}

	// A real mouse reaches SDL by itself; follow it so the arrows continue from where it left the cursor.
	window.addEventListener('mousemove', function (event) {
		if (!event.isTrusted) return;
		cursorX = event.clientX;
		cursorY = event.clientY;
	}, true);

	// On document, not window: the TV settings menu (games.js) listens on window and sees keys first.
	document.addEventListener('keydown', onKeyDown, true);
	document.addEventListener('keyup', onKeyUp, true);

	// The TV info screen in games.js registers the other keys while it is open and unregisters them after.
	window.APP_REMOTE_KEYS = ['ColorF0Red', 'ColorF1Green', 'ColorF2Yellow', 'ColorF3Blue',
		'MediaPlayPause', 'ChannelUp', 'ChannelDown', '0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];

	if (window.tizen) {
		try {
			tizen.tvinputdevice.registerKeyBatch(window.APP_REMOTE_KEYS);
		} catch (e) {
			console.error('registerKeyBatch failed', e);
		}
		// "Quit" in ScummVM ends the wasm program; close the TV app with it.
		Module.onExit = function () { tizen.application.getCurrentApplication().exit(); };
	}
})();
