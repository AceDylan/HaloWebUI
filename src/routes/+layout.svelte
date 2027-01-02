<script>
	import { io } from 'socket.io-client';

	import { onDestroy, onMount, tick, setContext } from 'svelte';
	import {
		config,
		user,
		settings,
		theme,
		WEBUI_NAME,
		mobile,
		socket,
		activeUserIds,
		USAGE_POOL,
		chatId,
		chatListRefreshRevision,
		tags,
		temporaryChatEnabled,
		isLastActiveTab,
		isApp,
		appInfo,
		toolServers
	} from '$lib/stores';
	import { goto } from '$app/navigation';
	import { page } from '$app/stores';
	import { Toaster, toast } from 'svelte-sonner';

	import { executeToolServer, getBackendConfig } from '$lib/apis';
	import { checkSessionToken } from '$lib/apis/auths';
	import { createSessionRenewal } from '$lib/utils/session-renewal';
	import { readBootConfig, restoreBootSession } from '$lib/utils/boot-session';
	import { APP_NAME } from '$lib/constants';

	import '../tailwind.css';
	import '../app.css';
	import '../halo.css';
	import '../scifi.css';
	import '../scifi-modes.css';
	import '../scifi-cinema.css';
	import '../scifi-instruments.css';
	import '../halo-orbit.css';
	import '../starcore-light.css';
	// last: it stops endless repainting animations of the sheets above on touch screens
	import '../motion-gate.css';

	import 'tippy.js/dist/tippy.css';

	import { WEBUI_BASE_URL, WEBUI_HOSTNAME } from '$lib/constants';
	import { appUpdate } from '$lib/utils/app-update';
	import { saveReadingPlace } from '$lib/utils/reload-place';
	import { CLIENT_DISCONNECT, createConnectionWatch } from '$lib/utils/connection-watch';
	import { pageNotices } from '$lib/utils/page-notices';
	import i18n, { initI18n, getLanguages, changeLanguage } from '$lib/i18n';
	import { bestMatchingLanguage } from '$lib/utils';
	import {
		approvePyodideConsent,
		canUsePyodideRuntime,
		getPyodideDownloadSummary,
		getPyodidePackagesForCode,
		hasPyodideConsent,
		usesRemotePyodideRuntime
	} from '$lib/utils/browser-ai-assets';
	import { initScrollbarAutohide } from '$lib/utils/scrollbars';
	import { setTextScale, TEXT_SCALE_DEFAULT } from '$lib/utils/text-scale';
	import { getAllTags } from '$lib/apis/chats';
	import { initPWAInstallSupport } from '$lib/utils/pwa';
	import { getFaviconWithDot, tabActivity } from '$lib/utils/tab-activity';
	import { applyHermesChatEvent } from '$lib/utils/hermes-activity';
	import {
		offerOrbitApproval,
		orbitPanelOpen,
		resolveOrbitApproval
	} from '$lib/components/orbit/approval-bridge';
	import { launchPath, leavePort } from '$lib/components/orbit/launch';
	import { getNotificationPreview } from '$lib/utils/notification-preview';
	import { createTabVisibility } from '$lib/utils/tab-visibility';
	import { listenForNotificationClicks, notify } from '$lib/utils/notify';
	import {
		acceptHubTheme,
		acceptHubEnter,
		acceptHubBeacon,
		acceptHubOpen,
		acceptHubPortLeave,
		answerHubBeacon,
		answerHubDesign,
		followHubTheme,
		hubPlacePath,
		keepHistoryWithHub,
		postActivityToHub,
		answerHubReload,
		postPlaceToHub,
		rememberHubOrigin,
		requestHubReauth,
		TASK_WINDOW_PATH,
		wantsHubWindow
	} from '$lib/utils/hub-embed';
	import { followHubTaskWindow } from '$lib/utils/task-window';
	import { isDarkMode } from '$lib/utils/dark-mode';
	import NotificationToast from '$lib/components/NotificationToast.svelte';
	import AppSidebar from '$lib/components/app/AppSidebar.svelte';

	setContext('i18n', i18n);

	// In the Bookmark Hub's frame the Hub owns Back: navigations replace the entry
	// (see hub-embed). Here, before any page below can navigate.
	if (typeof window !== 'undefined') {
		keepHistoryWithHub();
	}

	const bc = new BroadcastChannel('active-tab-channel');
	const PYODIDE_DISABLED_MESSAGE = 'Pyodide is disabled in this build.';
	const CHAT_COMPLETION_NOTIFICATION_TTL = 60 * 1000;

	let loaded = false;
	let bootUnavailable = false;
	// The boot could not reach the server (network down, server restarting): reload by itself when
	// the device comes back online, and every BOOT_RETRY_MS while it is online.
	const BOOT_RETRY_MS = 20000;
	let bootOffline = false;
	let bootRetryTimer = null;
	const bootRetry = () => {
		if (navigator.onLine === false) return;
		window.location.reload();
	};
	const onBootOffline = () => (bootOffline = true);
	const stopBootRetry = () => {
		if (bootRetryTimer) clearInterval(bootRetryTimer);
		bootRetryTimer = null;
		if (typeof window === 'undefined') return;
		window.removeEventListener('online', bootRetry);
		window.removeEventListener('offline', onBootOffline);
	};
	$: if (typeof window !== 'undefined' && loaded && bootUnavailable && !bootRetryTimer) {
		bootOffline = navigator.onLine === false;
		window.addEventListener('online', bootRetry);
		window.addEventListener('offline', onBootOffline);
		bootRetryTimer = setInterval(bootRetry, BOOT_RETRY_MS);
	}
	$: if (!bootUnavailable && bootRetryTimer) stopBootRetry();
	onDestroy(stopBootRetry);
	let bootDisposed = false;
	let currentSocket = null;
	let unsubscribeUser = null;
	const notifiedChatCompletions = new Map();

	const BREAKPOINT = 768;

	$: setTextScale($settings?.textScale ?? TEXT_SCALE_DEFAULT);

	const hasAuthenticatedConfig = (backendConfig) =>
		backendConfig?.default_prompt_suggestions !== undefined;

	const applyBackendConfig = (backendConfig) => {
		if (backendConfig?.status !== true) {
			return;
		}

		// Branding: treat APP_NAME as source of truth for frontend identity.
		// Backend config name may still be the upstream default ("Open WebUI"), which causes title flicker.
		config.set({ ...backendConfig, name: APP_NAME });
		WEBUI_NAME.set(APP_NAME);
	};

	const normalizeTheme = (rawTheme) => {
		if (rawTheme === 'system' || rawTheme === 'dark' || rawTheme === 'light') return rawTheme;
		if (rawTheme === 'oled-dark' || rawTheme === 'her' || rawTheme === 'rose-pine dark')
			return 'dark';
		if (rawTheme === 'rose-pine-dawn light') return 'light';
		return 'system';
	};

	const handleSocketConnectError = (err) => {
		console.log('connect_error', err);
	};

	// A tab open for weeks stays signed in (session-renewal.ts): the session check every few
	// hours and when the page comes back, its renewed token kept; only a definite 401 signs out.
	const sessionRenewal = createSessionRenewal({
		check: checkSessionToken,
		getToken: () => localStorage.token,
		onToken: (token) => {
			localStorage.token = token;
			user.update((value) => (value ? { ...value, token } : value));
		},
		onUnauthorized: () => {
			localStorage.removeItem('token');
			// Keep a fragment, except /auth's own (an OAuth token or the Hub's sign-in ticket).
			const fragment = window.location.pathname === '/auth' ? '' : window.location.hash;
			const here = `${window.location.pathname}${window.location.search}${fragment}`;
			// framed by the Bookmark Hub: it signs this tab in again (see hub-embed)
			requestHubReauth(null, window.location.pathname);
			window.location.replace(`/auth?redirect=${encodeURIComponent(here)}`);
		}
	});

	// Whether the page is on screen, for the server's "is anyone looking" (tab-visibility.ts):
	// a desktop tab left open in a background window must not hold back the webhook push.
	const tabVisibility = createTabVisibility();

	// 「重连中」 under the top bar while the socket stays down (connection-watch.ts decides when).
	const connectionWatch = createConnectionWatch({
		onChange: (reconnecting) => pageNotices().setReconnecting(reconnecting)
	});

	// The first connect of a page load happens while the sidebar is loading its
	// list anyway; refreshing it again doubled every sidebar request on load. A
	// first connect that comes late (the socket could not connect at first)
	// still refreshes, like any reconnect, to pick up what happened meanwhile.
	const FIRST_CONNECT_GRACE_MS = 5000;
	const socketSetupAt = Date.now();
	let socketConnectedOnce = false;

	const handleSocketConnect = () => {
		console.log('connected', currentSocket?.id);
		connectionWatch.connected();
		// A reconnect (network blip, backend restart, phone back from the background)
		// gets a fresh server-side session that knows nothing about this user until
		// it is told; re-join so presence and channel rooms follow the tab.
		if ($user && localStorage.token) {
			currentSocket?.emit('user-join', { auth: { token: localStorage.token } });
		}
		if (socketConnectedOnce || Date.now() - socketSetupAt > FIRST_CONNECT_GRACE_MS) {
			chatListRefreshRevision.update((value) => value + 1);
		}
		// A deploy always drops the socket: after a reconnect, look for a new build. The page
		// reloads into it by itself once nobody is in the middle of something (app-update.ts).
		if (socketConnectedOnce) void appUpdate()?.check(true);
		socketConnectedOnce = true;
	};

	const handleSocketReconnectAttempt = (attempt) => {
		console.log('reconnect_attempt', attempt);
	};

	const handleSocketReconnectFailed = () => {
		console.log('reconnect_failed');
	};

	const handleSocketDisconnect = (reason, details) => {
		console.log(`Socket ${currentSocket?.id} disconnected due to ${reason}`);
		connectionWatch.disconnected(reason);
		if (details) {
			console.log('Additional details:', details);
		}
	};

	const handleSocketUserList = (data) => {
		console.log('user-list', data);
		activeUserIds.set(data.user_ids);
	};

	const handleSocketUsage = (data) => {
		console.log('usage', data);
		USAGE_POOL.set(data['models']);
	};

	const detachSocketEventHandlers = (socketInstance) => {
		socketInstance?.off('chat-events', chatEventHandler);
		socketInstance?.off('channel-events', channelEventHandler);
		socketInstance?.off('connect_error', handleSocketConnectError);
		socketInstance?.off('connect', handleSocketConnect);
		socketInstance?.off('reconnect_attempt', handleSocketReconnectAttempt);
		socketInstance?.off('reconnect_failed', handleSocketReconnectFailed);
		socketInstance?.off('disconnect', handleSocketDisconnect);
		socketInstance?.off('user-list', handleSocketUserList);
		socketInstance?.off('usage', handleSocketUsage);
	};

	const attachSocketEventHandlers = (socketInstance) => {
		if (!socketInstance) {
			return;
		}

		socketInstance.off('chat-events', chatEventHandler);
		socketInstance.off('channel-events', channelEventHandler);

		if ($user) {
			socketInstance.on('chat-events', chatEventHandler);
			socketInstance.on('channel-events', channelEventHandler);
		}
	};

	const teardownSocket = (socketInstance) => {
		if (!socketInstance) {
			return;
		}

		detachSocketEventHandlers(socketInstance);
		socketInstance.disconnect();
		connectionWatch.disconnected(CLIENT_DISCONNECT);

		if (currentSocket === socketInstance) {
			currentSocket = null;
		}

		if ($socket === socketInstance) {
			socket.set(null);
		}
	};

	const shouldShowChatCompletionNotification = (event, data) => {
        // Dispatch acknowledgements are live cards, not completed answers.
        if (data?.auto_route || data?.mode_dispatch || data?.team_dispatch) return false;
		const now = Date.now();
		for (const [key, timestamp] of notifiedChatCompletions) {
			if (now - timestamp > CHAT_COMPLETION_NOTIFICATION_TTL) {
				notifiedChatCompletions.delete(key);
			}
		}

		const notificationKey = `${event.chat_id}:${event.message_id ?? data?.title ?? 'unknown'}`;
		if (notifiedChatCompletions.has(notificationKey)) {
			return false;
		}

		notifiedChatCompletions.set(notificationKey, now);
		return true;
	};

	const refreshSidebarChatList = (eventChatId) => {
		if (!eventChatId || $temporaryChatEnabled) {
			return;
		}
		chatListRefreshRevision.update((value) => value + 1);
	};

	const setupSocket = async (enableWebsocket) => {
		teardownSocket(currentSocket ?? $socket);

		const _socket = io(`${WEBUI_BASE_URL}` || undefined, {
			reconnection: true,
			reconnectionDelay: 1000,
			reconnectionDelayMax: 5000,
			randomizationFactor: 0.5,
			path: '/ws/socket.io',
			transports: enableWebsocket ? ['websocket'] : ['polling', 'websocket'],
			// Evaluated on every (re)connect: a token captured once would be presented
			// again after a re-login, and the backend then serves the tab without
			// knowing whose it is (no browser-side effect, but "no tab is open"
			// notifications would go out while this tab shows the reply).
			// The visibility rides along, so the server knows it before counting the tab.
			auth: (cb) =>
				cb({
					...(localStorage.token ? { token: localStorage.token } : {}),
					visibility: tabVisibility.report()
				})
		});

		currentSocket = _socket;
		socket.set(_socket);
		connectionWatch.started();

		_socket.on('connect_error', handleSocketConnectError);
		_socket.on('connect', handleSocketConnect);
		_socket.on('reconnect_attempt', handleSocketReconnectAttempt);
		_socket.on('reconnect_failed', handleSocketReconnectFailed);
		_socket.on('disconnect', handleSocketDisconnect);
		_socket.on('user-list', handleSocketUserList);
		_socket.on('usage', handleSocketUsage);
		attachSocketEventHandlers(_socket);
	};

	const executePythonAsWorker = async (id, code, cb) => {
		if (!canUsePyodideRuntime()) {
			if (cb) {
				cb({
					stdout: null,
					stderr: PYODIDE_DISABLED_MESSAGE,
					result: null
				});
			}
			return;
		}

		let result = null;
		let stdout = null;
		let stderr = null;

		let executing = true;
		const packages = getPyodidePackagesForCode(code);

		if (usesRemotePyodideRuntime() && !hasPyodideConsent()) {
			const shouldContinue = window.confirm(getPyodideDownloadSummary(packages, $i18n.t.bind($i18n)));
			if (!shouldContinue) {
				executing = false;
				if (cb) {
					cb({
						stdout: null,
						stderr: $i18n.t('已取消下载浏览器 Python 运行时。', {
							defaultValue: 'Browser Python runtime download was cancelled.'
						}),
						result: null
					});
				}
				return;
			}
			approvePyodideConsent();
		}

		const { default: PyodideWorker } = await import('$lib/workers/pyodide.worker?worker');
		const pyodideWorker = new PyodideWorker();

		pyodideWorker.postMessage({
			id: id,
			code: code,
			packages: packages
		});

		const executionTimeout = setTimeout(() => {
			if (executing) {
				executing = false;
				stderr = 'Execution Time Limit Exceeded';
				pyodideWorker.terminate();

				if (cb) {
					cb(
						JSON.parse(
							JSON.stringify(
								{
									stdout: stdout,
									stderr: stderr,
									result: result
								},
								(_key, value) => (typeof value === 'bigint' ? value.toString() : value)
							)
						)
					);
				}
			}
		}, 60000);

		pyodideWorker.onmessage = (event) => {
			console.log('pyodideWorker.onmessage', event);
			const { id, ...data } = event.data;

			console.log(id, data);

			executing = false;
			clearTimeout(executionTimeout);

			data['stdout'] && (stdout = data['stdout']);
			data['stderr'] && (stderr = data['stderr']);
			data['result'] && (result = data['result']);

			if (cb) {
				cb(
					JSON.parse(
						JSON.stringify(
							{
								stdout: stdout,
								stderr: stderr,
								result: result,
								generated_files: data.generated_files,
								file_warnings: data.file_warnings
							},
							(_key, value) => (typeof value === 'bigint' ? value.toString() : value)
						)
					)
				);
			}
			pyodideWorker.terminate();
		};

		pyodideWorker.onerror = (event) => {
			console.log('pyodideWorker.onerror', event);
			clearTimeout(executionTimeout);

			if (cb) {
				cb(
					JSON.parse(
						JSON.stringify(
							{
								stdout: stdout,
								stderr: stderr,
								result: result
							},
							(_key, value) => (typeof value === 'bigint' ? value.toString() : value)
						)
					)
				);
			}
			executing = false;
			pyodideWorker.terminate();
		};
	};

	const executeTool = async (data, cb) => {
		const toolServer = $settings?.toolServers?.find((server) => server.url === data.server?.url);
		const toolServerData = $toolServers?.find((server) => server.url === data.server?.url);

		console.log('executeTool', data, toolServer);

		if (toolServer) {
			console.log(toolServer);
			const res = await executeToolServer(
				(toolServer?.auth_type ?? 'bearer') === 'bearer' ? toolServer?.key : localStorage.token,
				toolServer.url,
				data?.name,
				data?.params,
				toolServerData
			);

			console.log('executeToolServer', res);
			if (cb) {
				cb(JSON.parse(JSON.stringify(res)));
			}
		} else {
			if (cb) {
				cb(
					JSON.parse(
						JSON.stringify({
							error: 'Tool Server Not Found'
						})
					)
				);
			}
		}
	};

	// Approval requests the backend re-sends until a tab answers: one toast per
	// request, not one per retry.
	const notifiedHermesApprovals = new Set();

	const chatEventHandler = async (event, cb) => {
		const chat = $page.url.pathname.includes(`/c/${event.chat_id}`);

		let isFocused = document.visibilityState !== 'visible';
		if (window.electronAPI) {
			const res = await window.electronAPI.send({
				type: 'window:isFocused'
			});
			if (res) {
				isFocused = res.isFocused;
			}
		}

		await tick();
		const type = event?.data?.type ?? null;
		const data = event?.data?.data ?? null;
		// Runs ending and approvals update the sidebar / tab state now, not at
		// the next poll.
		applyHermesChatEvent(event);

		// A hermes approval is answered by the dialog in the chat it belongs to.
		// A tab not showing that chat answers "nothing here" at once, so the
		// backend asks again in two seconds - by then the person may have
		// opened the chat (from the toast below) and the dialog shows. Holding
		// the call instead used to block the whole approval window.
		if (type === 'hermes:approval' && typeof cb === 'function') {
			if (!offerOrbitApproval(event.chat_id, data, cb)) {
				const showsChat =
					event.chat_id === $chatId &&
					($temporaryChatEnabled ||
						window.location.pathname.includes(`/c/${event.chat_id}`));
				if (!showsChat) {
					cb(null);
				}
			}
		} else if (type === 'hermes:approval:resolved') {
			resolveOrbitApproval(data?.request_id, data?.run_id);
		}

		if (type === 'chat:title' || type === 'chat:reload') {
			refreshSidebarChatList(event.chat_id);
		} else if (type === 'chat:tags') {
			tags.set(await getAllTags(localStorage.token));
			refreshSidebarChatList(event.chat_id);
		}

		if ((event.chat_id !== $chatId && !$temporaryChatEnabled) || isFocused) {
			if (type === 'chat:completion') {
				const { done, content, title } = data;

				if (done) {
					if (!shouldShowChatCompletionNotification(event, data)) {
						return;
					}
					// The answer's last paragraph, not "Tool Executed Tool Executed…"
					// from the transcript or the visual card's source.
					const preview =
						getNotificationPreview(content) ||
						(data?.error?.content ? `${data.error.content}`.slice(0, 200) : '') ||
						$i18n.t('The reply is ready');

					if ($isLastActiveTab) {
						if ($settings?.notificationEnabled ?? false) {
							void notify(`${title} | ${APP_NAME}`, {
								body: preview,
								icon: `${WEBUI_BASE_URL}/static/favicon.png`,
								tag: `chat:${event.chat_id}`,
								url: `/c/${event.chat_id}`
							});
						}
					}

					toast.custom(NotificationToast, {
						componentProps: {
							onClick: () => {
								goto(`/c/${event.chat_id}`);
							},
							content: preview,
							title: title
						},
						duration: 15000,
						unstyled: true
					});
				}
			} else if (type === 'hermes:approval') {
				// A hermes run in another chat (or in this one while the tab is
				// hidden) is paused on a command approval. The dialog only shows in
				// the chat itself, so point at it before the request auto-denies.
				const requestId = `${data?.request_id ?? ''}`;
				if (requestId && notifiedHermesApprovals.has(requestId)) {
					return;
				}
				if (requestId) {
					notifiedHermesApprovals.add(requestId);
				}
				const title = $i18n.t('Hermes is waiting for your approval');
				const detail = `${data?.command || data?.description || ''}`.trim();
				const body = detail
					? detail.length > 200
						? `${detail.slice(0, 199)}…`
						: detail
					: $i18n.t('Open the chat to allow or deny the command.');

				if ($isLastActiveTab && ($settings?.notificationEnabled ?? false)) {
					void notify(`${title} | ${APP_NAME}`, {
						body,
						icon: `${WEBUI_BASE_URL}/static/favicon.png`,
						tag: `hermes-approval:${event.chat_id}`,
						url: `/c/${event.chat_id}`
					});
				}

				if ($orbitPanelOpen) {
					// Already displayed inside the top-layer 星港 dialog; avoid stacking an unreachable toast behind it.
					return;
				}
				toast.custom(NotificationToast, {
					componentProps: {
						onClick: () => {
							goto(`/c/${event.chat_id}`);
						},
						content: body,
						title
					},
					duration: 20000,
					unstyled: true
				});
			}
		} else if (data?.session_id === $socket.id) {
			if (type === 'execute:python') {
				console.log('execute:python', data);
				executePythonAsWorker(data.id, data.code, cb);
			} else if (type === 'execute:tool') {
				console.log('execute:tool', data);
				executeTool(data, cb);
			} else if (type === 'request:chat:completion') {
				// Legacy "directConnections" path (browser makes the OpenAI-compatible request).
				// This UI now uses server-side connections, so we explicitly reject to avoid hanging tasks.
				try {
					cb({
						error: {
							message: 'Direct connections are disabled. Please use Settings > Connections.',
							type: 'direct_connections_disabled'
						}
					});
				} catch (e) {
					// no-op
				} finally {
					try {
						const channel = data?.channel;
						if (channel) {
							$socket.emit(channel, { done: true });
						}
					} catch (e) {
						// no-op
					}
				}
			} else {
				console.log('chatEventHandler', event);
			}
		}
	};

	const channelEventHandler = async (event) => {
		if (event.data?.type === 'typing') {
			return;
		}

		// check url path
		const channel = $page.url.pathname.includes(`/channels/${event.channel_id}`);

		let isFocused = document.visibilityState !== 'visible';
		if (window.electronAPI) {
			const res = await window.electronAPI.send({
				type: 'window:isFocused'
			});
			if (res) {
				isFocused = res.isFocused;
			}
		}

		if ((!channel || isFocused) && event?.user?.id !== $user?.id) {
			await tick();
			const type = event?.data?.type ?? null;
			const data = event?.data?.data ?? null;

			if (type === 'message') {
				if ($isLastActiveTab) {
					if ($settings?.notificationEnabled ?? false) {
						void notify(`${data?.user?.name} (#${event?.channel?.name}) | ${APP_NAME}`, {
							body: data?.content,
							icon: data?.user?.profile_image_url ?? `${WEBUI_BASE_URL}/static/favicon.png`,
							tag: `channel:${event.channel_id}`,
							url: `/channels/${event.channel_id}`
						});
					}
				}

				toast.custom(NotificationToast, {
					componentProps: {
						onClick: () => {
							goto(`/channels/${event.channel_id}`);
						},
						content: data?.content,
						title: event?.channel?.name
					},
					duration: 15000,
					unstyled: true
				});
			}
		}
	};

	let teardownLayout = null;
	onDestroy(() => {
		bootDisposed = true;
		teardownLayout?.();
	});

	// 置顶小窗 held by the Hub (routes/task-window): always on screen beside the real page, so it must
	// not count as a tab somebody is looking at — no socket, no presence, no session upkeep of its own.
	const bootTaskWindow = async () => {
		theme.set(normalizeTheme(localStorage.theme));
		await initI18n(localStorage?.locale);
		if (bootDisposed) return;
		document.getElementById('splash-screen')?.remove();
		loaded = true;
	};

	onMount(async () => {
		if (window.location.pathname === TASK_WINDOW_PATH) return void (await bootTaskWindow());
		initScrollbarAutohide();
		appUpdate(); // from here on it knows when the page was last touched
		// A notification clicked (static/sw.js focused this tab): open its chat in-app.
		const stopNotificationClicks = listenForNotificationClicks((path) => void goto(path));

		const cleanupPWA = await initPWAInstallSupport();

		if (typeof window !== 'undefined' && window.applyTheme) {
			window.applyTheme();
		}

		if (window?.electronAPI) {
			const info = await window.electronAPI.send({
				type: 'app:info'
			});

			if (info) {
				isApp.set(true);
				appInfo.set(info);

				const data = await window.electronAPI.send({
					type: 'app:data'
				});

				if (data) {
					appData.set(data);
				}
			}
		}

		// Listen for messages on the BroadcastChannel
		bc.onmessage = (event) => {
			if (event.data === 'active') {
				isLastActiveTab.set(false); // Another tab became active
			}
		};

		// Set yourself as the last active tab when this tab is focused
		const handleVisibilityChange = () => {
			document.documentElement.classList.toggle('motion-paused', document.hidden);
			connectionWatch.visible(!document.hidden);
			// Only on a live socket: a buffered report would replay stale after a reconnect,
			// whose handshake already carries the current state.
			// ($socket: the same instance as currentSocket, typed.)
			const visibility = tabVisibility.report();
			if ($socket?.connected) $socket.emit('presence:visibility', visibility);
			if (document.visibilityState === 'visible') {
				sessionRenewal.visible();
				void appUpdate()?.check();
				isLastActiveTab.set(true); // This tab is now the active tab
				bc.postMessage('active'); // Notify other tabs that this tab is active
			}
		};

		// Add event listener for visibility state changes
		document.addEventListener('visibilitychange', handleVisibilityChange);

		// Call visibility change handler initially to set state on load
		handleVisibilityChange();

		const normalizedTheme = normalizeTheme(localStorage.theme);
		if (localStorage.theme !== normalizedTheme) {
			localStorage.theme = normalizedTheme;
		}
		theme.set(normalizedTheme);

		// Framed by the Bookmark Hub: its theme changed (see hub-embed).
		const onHubTheme = (event) => {
			const next = acceptHubTheme(event, $config?.hub_origin);
			if (next) followHubTheme(next, normalizeTheme(localStorage.theme));
			if (acceptHubEnter(event, $config?.hub_origin) && !document.hidden) {
				// The Hub hides this frame without hiding the page: back on screen, the socket
				// gets its moment to reconnect before 「重连中」 shows.
				connectionWatch.shown();
				const shell = document.querySelector('[data-halo-main]');
				if (shell) { shell.classList.remove('halo-enter'); void shell.getBoundingClientRect(); shell.classList.add('halo-enter'); }
			}
			// The Hub flies its ring of light onto our new chat's orb (see hub-embed).
			const beaconAsk = acceptHubBeacon(event, $config?.hub_origin);
			if (beaconAsk) answerHubBeacon(beaconAsk);
			// Its "改界面" asks what is at a spot of this page (see hub-design).
			answerHubDesign(event, $config?.hub_origin);
			// It holds 置顶小窗 for us, and a task picked there opens here.
			followHubTaskWindow(event);
			const wanted = acceptHubOpen(event, $config?.hub_origin);
			if (wanted && !(wanted.startsWith('/port') && $user && launchPath(wanted, wantsHubWindow(event)))) void goto(wanted);
			if (acceptHubPortLeave(event, $config?.hub_origin)) leavePort();
			// It reloads after its own deploy, and this frame with it: only when we are idle too.
			answerHubReload(event, $config?.hub_origin, {
				idle: () => appUpdate()?.idle() ?? true,
				leaving: () => saveReadingPlace()
			});
		};
		window.addEventListener('message', onHubTheme);

		mobile.set(window.innerWidth < BREAKPOINT);

		const onResize = () => {
			if (window.innerWidth < BREAKPOINT) {
				mobile.set(true);
			} else {
				mobile.set(false);
			}
		};
		window.addEventListener('resize', onResize);

		unsubscribeUser = user.subscribe((value) => {
			if (value) {
				attachSocketEventHandlers(currentSocket);
				sessionRenewal.start();
			} else {
				sessionRenewal.stop();
				currentSocket?.off('chat-events', chatEventHandler);
				currentSocket?.off('channel-events', channelEventHandler);
			}
		});

		// (an async onMount's returned function is ignored by Svelte: onDestroy calls this)
		teardownLayout = () => {
			stopNotificationClicks();
			cleanupPWA?.();
			unsubscribeUser?.();
			unsubscribeUser = null;
			document.removeEventListener('visibilitychange', handleVisibilityChange);
			bc.onmessage = null;
			bc.close();
			teardownSocket(currentSocket);
			connectionWatch.dispose();
			sessionRenewal.stop();
			window.removeEventListener('resize', onResize);
			window.removeEventListener('message', onHubTheme);
		};
		if (bootDisposed) { teardownLayout(); return; }

		const configToken = localStorage.getItem('token');
		let backendConfig = null;
		try {
			backendConfig = await readBootConfig(configToken ?? '', getBackendConfig);
		} catch (error) {
			console.error('Error loading backend config:', error);
		}
		// Initialize i18n even if we didn't get a backend config,
		// so `/error` can show something that's not `undefined`.

		await initI18n(localStorage?.locale);
		if (!localStorage.locale) {
			const languages = await getLanguages();
			const browserLanguages = navigator.languages
				? navigator.languages
				: [navigator.language || navigator.userLanguage];
			const lang = backendConfig?.default_locale
				? backendConfig.default_locale
				: bestMatchingLanguage(languages, browserLanguages, 'en-US');
			await changeLanguage(lang);
		}

		if (bootDisposed) return;
		if (localStorage.getItem('token') !== configToken) {
			bootUnavailable = true;
		} else if (backendConfig?.status === true) {
			// Save Backend Status to Store
			applyBackendConfig(backendConfig);

			if ($config) {
				await setupSocket($config.features?.enable_websocket ?? true);

				bootUnavailable = (await restoreBootSession({
					configToken, storage: localStorage, location: window.location,
					isDisposed: () => bootDisposed,
					loadConfig: async (token) => hasAuthenticatedConfig($config) ? null : readBootConfig(token, getBackendConfig),
					accept: (sessionUser, token, authenticatedConfig) => {
						applyBackendConfig(authenticatedConfig);
						$socket?.emit('user-join', { auth: { token } });
						user.set(sessionUser);
					},
					reauth: () => requestHubReauth(null, window.location.pathname),
					redirect: (url) => goto(url, { replaceState: true })
				})) === 'retry';
			}
		} else if (localStorage.token) {
			// A cold network can fail before the session check; keep the original URL for retry.
			bootUnavailable = true;
		} else {
			// Redirect to /error when Backend Not Detected
			await goto(`/error`);
		}

		if (bootDisposed) return;
		await tick();
		document.getElementById('splash-screen')?.remove();
		loaded = true;
	});

	// A reply running, or finished while the tab was in the background, puts a
	// dot on the favicon (blue / green; amber while a hermes run waits for an
	// approval); the chat page prefixes its title too.
	$: faviconBaseHref = `${WEBUI_BASE_URL}/static/${
		$theme === 'dark' ||
		($theme === 'system' &&
			typeof window !== 'undefined' &&
			window.matchMedia('(prefers-color-scheme: dark)').matches)
			? 'favicon-dark.png'
			: 'favicon.png'
	}`;
	let faviconBadgeHref = null;
	const refreshFaviconBadge = async (activity, baseHref) => {
		if (activity === 'idle' || typeof document === 'undefined') {
			faviconBadgeHref = null;
			return;
		}
		const href = await getFaviconWithDot(baseHref, activity);
		if ($tabActivity === activity) {
			faviconBadgeHref = href;
		}
	};
	$: void refreshFaviconBadge($tabActivity, faviconBaseHref);
	// Framed by the Bookmark Hub: the same state marks the Hub's "AI 聊天" tab,
	// since the Hub hides this frame instead of closing it.
	$: postActivityToHub(
		$tabActivity === 'approval' ? 'running' : $tabActivity,
		$config?.hub_origin
	);
	$: rememberHubOrigin($config?.hub_origin);
	// ...and which chat is on screen, so the Hub's 「重新载入」 / 「新标签页打开」 come
	// back to it. The address is read from window.location: a new chat's shallow
	// replaceState('/c/<id>') leaves $page.url behind, while $chatId catches it.
	$: postPlaceToHub(
		hubPlacePath($page.url && typeof window !== 'undefined' ? window.location.pathname : '', $chatId),
		$config?.hub_origin
	);
</script>

<svelte:head>
	<title>{$WEBUI_NAME}</title>
	<link crossorigin="anonymous" rel="icon" href={faviconBadgeHref ?? faviconBaseHref} />

	<!-- rosepine themes have been disabled as it's not up to date with our latest version. -->
	<!-- feel free to make a PR to fix if anyone wants to see it return -->
	<!-- <link rel="stylesheet" type="text/css" href="/themes/rosepine.css" />
	<link rel="stylesheet" type="text/css" href="/themes/rosepine-dawn.css" /> -->
</svelte:head>

{#if loaded && bootUnavailable}
	<main
		class="min-h-[100dvh] grid place-content-center justify-items-center bg-gray-50 px-6 text-center dark:bg-gray-900"
		data-session-unavailable
	>
		<p role="status" class="text-sm text-gray-500 dark:text-gray-400">
			{#if bootOffline}
				网络断开了，连上后会自动重试。登录状态已保留。
			{:else}
				{$i18n.t('Could not verify your session. Your sign-in has been kept.')}
				<br />
				<span class="text-xs">稍后会自动重试。</span>
			{/if}
		</p>
		<button type="button" class="halo-button halo-button--primary mt-5" on:click={() => window.location.reload()}>
			{$i18n.t('Retry')}
		</button>
	</main>
{:else if loaded}
	<a
		href="#main-content"
		class="sr-only focus:not-sr-only focus:absolute focus:z-[9999] focus:top-2 focus:left-2 focus:px-4 focus:py-2 focus:bg-white focus:dark:bg-gray-900 focus:text-sm focus:rounded-lg focus:shadow-lg"
	>
		{$i18n?.t?.('Skip to content') ?? 'Skip to content'}
	</a>
	{#if $isApp}
		<div class="flex flex-row h-screen">
			<AppSidebar />

			<div id="main-content" role="main" class="w-full flex-1 max-w-[calc(100%-4.5rem)]">
				<slot />
			</div>
		</div>
	{:else}
		<div id="main-content" role="main">
			<slot />
		</div>
	{/if}
{/if}

<Toaster
	theme={$isDarkMode ? 'dark' : 'light'}
	richColors
	closeButton
	position="top-right"
	toastOptions={{
		duration: 4000
	}}
/>
