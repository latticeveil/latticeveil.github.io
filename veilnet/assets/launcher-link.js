(function () {
  const signedOutBox = document.getElementById("launcherLinkSignedOut");
  const usernameRequiredBox = document.getElementById("launcherLinkUsernameRequired");
  const readyBox = document.getElementById("launcherLinkReady");
  const successBox = document.getElementById("launcherLinkSuccess");
  const statusEl = document.getElementById("launcherLinkStatus");
  const signInBtn = document.getElementById("launcherLinkSignInBtn");
  const pickUsernameBtn = document.getElementById("launcherLinkPickUsernameBtn");
  const issueCodeBtn = document.getElementById("launcherIssueCodeBtn");
  const codeBlock = document.getElementById("launcherCodeBlock");
  const codeText = document.getElementById("launcherCodeText");
  const copyCodeBtn = document.getElementById("launcherCopyCodeBtn");
  const launchGameBtn = document.getElementById("launcherLaunchGameBtn");
  const launchHint = document.getElementById("launcherLaunchHint");
  const codeTimer = document.getElementById("launcherCodeTimer");
  const usernameText = document.getElementById("launcherLinkUsernameText");

  if (
    !signedOutBox ||
    !usernameRequiredBox ||
    !readyBox ||
    !successBox ||
    !statusEl ||
    !signInBtn ||
    !pickUsernameBtn ||
    !issueCodeBtn ||
    !codeBlock ||
    !codeText ||
    !copyCodeBtn ||
    !launchGameBtn ||
    !launchHint ||
    !codeTimer ||
    !usernameText
  ) {
    return;
  }

  const FUNCTIONS_BASE = `${String(VEILNET_CONFIG?.SUPABASE_URL || "").replace(/\/+$/, "")}/functions/v1`;
  const ISSUE_URL = `${FUNCTIONS_BASE}/launcher-issue`;
  const LAUNCHER_FALLBACK_URL = (() => {
    if ((window.location.pathname || "").includes("/veilnet/")) return "/veilnet/";
    return "/";
  })();
  const query = new URLSearchParams(window.location.search);
  const AUTO_START = query.get("autostart") === "1";
  const PLATFORM = String(query.get("platform") || "").toLowerCase();
  const IS_ANDROID_LINK = PLATFORM === "android" || /Android/i.test(navigator.userAgent || "");

  // Which client asked for this login. LatticeVeil Unity and the frozen MonoGame
  // Legacy client are separate applications with separate URL protocols, so the
  // callback must go back to the one that started the flow. An unknown or missing
  // client never opens an arbitrary executable: the page shows the code instead.
  const ROUTING = window.LatticeVeilRouting;
  const CLIENT = ROUTING ? ROUTING.normalizeClient(query.get("client")) : "";
  const CLIENT_NAME = ROUTING && CLIENT ? ROUTING.labelFor(CLIENT) : "";

  function buildCallbackUrl(code) {
    if (!ROUTING || !CLIENT) return "";
    return ROUTING.buildCallbackUrl({ client: CLIENT, code, android: IS_ANDROID_LINK });
  }

  let countdownInterval = null;
  let expiresAtMs = 0;
  let activeCode = "";
  let autoLaunchAttempted = false;

  function setStatus(message, isError) {
    statusEl.textContent = message || "";
    statusEl.style.color = isError ? "#ff8f8f" : "";
  }

  function setSection(section) {
    signedOutBox.style.display = section === "signed_out" ? "flex" : "none";
    usernameRequiredBox.style.display = section === "username_required" ? "flex" : "none";
    readyBox.style.display = section === "ready" ? "flex" : "none";
    successBox.style.display = section === "success" ? "flex" : "none";
  }

  function redirectToLogin() {
    const returnPath = `${window.location.pathname}${window.location.search || ""}`;
    window.location.href = `/veilnet/login.html?return=${encodeURIComponent(returnPath)}`;
  }

  function clearCodeBlock() {
    activeCode = "";
    codeText.textContent = "";
    codeBlock.style.display = "none";
    launchHint.style.display = "none";
    stopCountdown();
    codeTimer.textContent = "";
  }

  function stopCountdown() {
    if (countdownInterval) {
      clearInterval(countdownInterval);
      countdownInterval = null;
    }
  }

  function formatRemaining(ms) {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const minutes = Math.floor(totalSec / 60);
    const seconds = totalSec % 60;
    return `${minutes}:${seconds.toString().padStart(2, "0")}`;
  }

  function updateCountdown() {
    if (!expiresAtMs) {
      codeTimer.textContent = "";
      return;
    }
    const remaining = expiresAtMs - Date.now();
    if (remaining <= 0) {
      codeTimer.textContent = "Expired";
      stopCountdown();
      return;
    }
    codeTimer.textContent = `Expires in ${formatRemaining(remaining)}`;
  }

  function startCountdown(expiresAtIso) {
    const parsed = Date.parse(expiresAtIso || "");
    expiresAtMs = Number.isFinite(parsed) ? parsed : 0;
    stopCountdown();
    updateCountdown();
    if (expiresAtMs > Date.now()) {
      countdownInterval = setInterval(updateCountdown, 1000);
    }
  }

  function openLoginModal() {
    if (typeof window.__openVeilnetLoginModal === "function") {
      window.__openVeilnetLoginModal();
      return;
    }
    const ddLogin = document.querySelector("[data-veil-login]");
    if (ddLogin) ddLogin.click();
  }

  function openUsernameModal() {
    if (typeof window.__openVeilnetUsernameModal === "function") {
      window.__openVeilnetUsernameModal();
    }
  }

  function mapIssueError(res, payload) {
    const key = String(payload?.error || "");
    if (res.status === 409 && key === "username_required") {
      return "You must set a username before linking.";
    }
    if (res.status === 429 && (key === "active_code_exists" || key === "rate_limited")) {
      return "You already have an active code. Use it or wait for it to expire.";
    }
    if (res.status === 401) {
      return "Session expired; sign in again.";
    }
    if (res.status === 404) {
      return "Link service not deployed yet.";
    }
    if (key === "launcher_link_codes_schema_mismatch") {
      return "Server setup incomplete (DB table).";
    }
    if (key === "table_missing" || key === "launcher_link_codes_table_missing") {
      return "Server setup incomplete (DB table).";
    }
    if (key === "misconfigured_env") {
      return "Launcher link service is misconfigured on the server.";
    }
    if (key === "db_error" || key === "code_issue_failed") {
      return "Link code generation failed. Please try again.";
    }
    return key || "Failed to generate code.";
  }

  async function issueCode(event) {
    if (event && typeof event.preventDefault === "function") {
      event.preventDefault();
      event.stopPropagation();
    }
    issueCodeBtn.disabled = true;
    setStatus("Generating code...", false);
    try {
      const token = await VeilnetAuth.getToken();
      if (!token) {
        setSection("signed_out");
        throw new Error("Please sign in first.");
      }

      const res = await fetch(ISSUE_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          apikey: VEILNET_CONFIG.SUPABASE_ANON_KEY,
          "Content-Type": "application/json"
        },
        body: "{}"
      });

      const rawText = await res.text().catch(() => "");
      let payload = {};
      try {
        payload = rawText ? JSON.parse(rawText) : {};
      } catch {
        payload = {};
      }
      if (!res.ok) {
        const snippet = String(rawText || payload || "").slice(0, 500);
        console.error("[launcher-link] launcher-issue failed body:", snippet);
        console.error("[launcher-link] launcher-issue failed", {
          status: res.status,
          body: snippet
        });
        if (res.status === 409 && payload?.error === "username_required") {
          setSection("username_required");
          openUsernameModal();
        }
        throw new Error(mapIssueError(res, payload));
      }

      const code = String(payload?.code || "").trim();
      if (!code) {
        console.error("[launcher-link] launcher-issue invalid payload", payload);
        throw new Error("Link code response was invalid.");
      }

      // --- Redirect to the protocol handler of the requesting client ---
      const redirectUrl = buildCallbackUrl(code);
      setSection("success");

      if (!redirectUrl) {
        // The requesting client is unknown: fail safe, keep the code visible and
        // let the player paste it instead of opening the wrong application.
        setStatus("Signed in. Copy this code and paste it into the game you want to use.", false);
        codeText.textContent = code;
        codeBlock.style.display = "flex";
        copyCodeBtn.style.display = "";
        issueCodeBtn.style.display = "none";
        launchGameBtn.style.display = "none";
        startCountdown(payload?.expiresAt || payload?.expires_at || "");
        launchHint.textContent =
          "This page was opened without a client identity, so no application was launched. " +
          "Open the game, choose Sign In, and paste the code there.";
        launchHint.style.display = "block";
        return;
      }

      setStatus(`LOGIN SUCCESS. Opening ${IS_ANDROID_LINK ? "the LatticeVeil Android app" : CLIENT_NAME}...`, false);

      // Update UI to reflect the redirect.
      issueCodeBtn.style.display = "none";
      codeBlock.style.display = "none";
      copyCodeBtn.style.display = "none";
      launchGameBtn.style.display = "none";
      codeTimer.style.display = "none";
      
      launchHint.textContent = IS_ANDROID_LINK
        ? "Tap Continue when your browser asks to open the LatticeVeil Android app. This tab will stay open."
        : `Your browser should ask for permission to open ${CLIENT_NAME}. If it doesn't, you may need to launch the game manually first.`;
      launchHint.style.display = "block";

      // Perform the redirect to trigger the launcher.
      window.location.href = redirectUrl;
      if (IS_ANDROID_LINK) return;
      setTimeout(() => {
        try { window.close(); } catch {}
      }, 900);
      setTimeout(() => {
        if (!document.hidden) window.location.href = LAUNCHER_FALLBACK_URL;
      }, 3500);
    } catch (err) {
      autoLaunchAttempted = false;
      setStatus(err?.message || "Failed to generate code.", true);
    } finally {
      issueCodeBtn.disabled = false;
    }
  }

  function maybeAutoLaunch() {
    if (!AUTO_START || autoLaunchAttempted) return;
    autoLaunchAttempted = true;
    if (IS_ANDROID_LINK) {
      issueCodeBtn.textContent = "OPEN ANDROID APP";
      setStatus("Tap OPEN ANDROID APP to finish login. Your browser will ask before opening the app.", false);
      return;
    }
    issueCode();
  }

  function applyClientLabels() {
    if (!CLIENT || !CLIENT_NAME) return;
    issueCodeBtn.textContent = `Open ${CLIENT_NAME}`;
    launchGameBtn.textContent = `Launch ${CLIENT_NAME}`;
    const hintLink = launchHint.querySelector("a");
    if (hintLink) hintLink.setAttribute("href", LAUNCHER_FALLBACK_URL);
  }

  async function refreshState() {
    try {
      const user = await VeilnetAuth.getUser();
      if (!user) {
        clearCodeBlock();
        setSection("signed_out");
        if (AUTO_START) {
          setStatus("Redirecting to Veilnet login...", false);
          redirectToLogin();
        }
        return;
      }

      const profile = await VeilnetAuth.getMyProfile().catch(() => null);
      const username = String(profile?.username || "").trim();
      if (!username) {
        clearCodeBlock();
        setSection("username_required");
        setStatus("Choose a username to continue linking.", true);
        openUsernameModal();
        return;
      }

      usernameText.textContent = username;
      setSection("ready");
      setStatus("", false);
      maybeAutoLaunch();
    } catch (err) {
      setSection("signed_out");
      setStatus(err?.message || "Failed to load session.", true);
    }
  }

  signInBtn.addEventListener("click", () => {
    setStatus("", false);
    openLoginModal();
  });

  pickUsernameBtn.addEventListener("click", () => {
    openUsernameModal();
  });

  issueCodeBtn.addEventListener("click", issueCode);

  applyClientLabels();

  if (AUTO_START) {
    issueCodeBtn.textContent = IS_ANDROID_LINK
      ? "OPEN ANDROID APP"
      : CLIENT_NAME
        ? `OPENING ${CLIENT_NAME.toUpperCase()}...`
        : "WAITING TO SIGN IN";
  }

  copyCodeBtn.addEventListener("click", async () => {
    const code = codeText.textContent || "";
    if (!code) return;
    try {
      await navigator.clipboard.writeText(code);
      setStatus("Code copied.", false);
    } catch {
      setStatus("Unable to copy. Copy it manually.", true);
    }
  });

  launchGameBtn.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    const launchUrl = ROUTING && CLIENT ? ROUTING.buildLaunchUrl(CLIENT) : "";
    if (!launchUrl) {
      setStatus("This page was opened without a client identity, so no application was launched.", true);
      return;
    }
    const probe = document.createElement("iframe");
    probe.style.display = "none";
    probe.setAttribute("aria-hidden", "true");
    probe.src = launchUrl;
    document.body.appendChild(probe);
    setTimeout(() => {
      try { probe.remove(); } catch {}
    }, 1500);
    setStatus(`Trying to open ${CLIENT_NAME}...`, false);
  });

  const fallbackLink = launchHint.querySelector("a");
  if (fallbackLink) {
    fallbackLink.setAttribute("href", LAUNCHER_FALLBACK_URL);
  }

  window.addEventListener("focus", refreshState);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refreshState();
  });
  setInterval(refreshState, 3000);

  refreshState();
})();
