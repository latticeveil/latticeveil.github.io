// TOS Acceptance System
//
// Re-acceptance model: TOS_VERSION is bumped whenever the terms change
// materially. localStorage stores the version that was accepted; any user
// whose stored version is older sees the modal again — no bypass, since
// the gate also re-checks on every Google auth / login flow.
// Current version: 2 — added mandatory messaging safety rules
// (no password sharing, private messaging conduct, LatticeVeil
// not responsible for messaging outcomes, upcoming report option).
const TOS_VERSION = '2';

// The reader is a separate product from the game, so its download gate needs
// its own terms. The site/game TOS below stays unchanged.
const DOWNLOAD_TERMS_HTML = `
    <h3>📋 LATTICEVEIL READER — DOWNLOAD TERMS</h3>
    <p>These terms cover the LatticeVeil Reader Android app and the chapters it downloads from this site.</p>

    <h3>1. ACCEPTANCE</h3>
    <p>By downloading or installing the reader you agree to these terms. If you do not agree, do not install the app.</p>

    <h3>2. LICENSE</h3>
    <p>You get a personal, non-exclusive, non-transferable, revocable licence to install and use the reader on devices you own, for personal, non-commercial reading.</p>

    <h3>3. RESTRICTIONS</h3>
    <ul>
        <li>Do not redistribute, sell, or sublicense the APK.</li>
        <li>Do not reverse engineer or decompile the app except where the law expressly allows it.</li>
        <li>Do not use the app to infringe anyone's rights or to bypass this site's access rules.</li>
    </ul>

    <h3>4. NOVEL CONTENT</h3>
    <p>The novels and chapters are fiction provided for personal reading. Chapter files are stored on your device so the library works offline; keep them for your own reading and do not republish them.</p>

    <h3>5. UPDATES &amp; NETWORK USE</h3>
    <p>The app periodically checks this site for new chapters and for a replacement build. Installing a replacement uses Android's installer and may ask you to allow installs from this app. Downloading chapters and updates uses your network connection, so data charges may apply.</p>

    <h3>6. PRIVACY &amp; STORAGE</h3>
    <p>The reader does not require an account. Your reading position, settings, and downloaded chapters stay on your device. The site's web server may keep standard request logs.</p>

    <h3>7. NO WARRANTY</h3>
    <p>The app and chapters are provided "AS-IS" without warranties. Updates may change or remove features, and LatticeVeil is not liable for damage arising from use of the app.</p>

    <h3>8. AGE REQUIREMENTS</h3>
    <p>You must be at least 13 years old to use LatticeVeil. Users under 18 require parental consent.</p>

    <h3>📄 WEBSITE PRIVACY</h3>
    <p>The site's <a href="/privacy.html" target="_blank" rel="noopener">Privacy Policy</a> also applies to this website. The terms above govern the reader app.</p>
`;

if (typeof TOSAcceptance === 'undefined') {
class TOSAcceptance {
    constructor() {
        this.acceptedVersion = localStorage.getItem('latticeveil_tos_accepted') || null;
        this.accepted = this.acceptedVersion === TOS_VERSION;
        this.downloadAccepted = localStorage.getItem('latticeveil_download_tos_accepted') === 'true';
        this.downloadInitiated = false;
        this.init();
    }

    init() {
        // Reader pages load this file only to show the download terms, so they
        // must not get the site-wide TOS on page load, and must not have their
        // own download links intercepted.
        const downloadOnly = window.LV_TOS_DOWNLOAD_ONLY === true;

        if (!this.accepted && !downloadOnly) {
            this.showSiteTOS();
        }
        
        if (!downloadOnly) {
            this.setupDownloadTOS();
        }
        
        // Setup Google OAuth TOS
        this.setupGoogleAuthTOS();
    }

    showSiteTOS() {
        const modal = this.createTOSModal('site');
        document.body.appendChild(modal);
    }

    showDownloadTOS(kind) {
        // The reader APK and the Windows installer are different products and
        // must not share one agreement. Infer the product from the pending file
        // when the caller does not name it explicitly.
        const pending = this.pendingDownload || {};
        const inferred = /LatticeVeilReader\.apk$/i.test(pending.filename || '') ? 'reader' : 'installer';
        const modal = this.createTOSModal('download', kind || inferred);
        document.body.appendChild(modal);

        const focusTarget = modal.querySelector('.tos-close') || modal.querySelector('.tos-content');
        if (focusTarget) focusTarget.focus();
    }

    createTOSModal(type, kind = 'installer') {
        const isReaderDownload = type === 'download' && kind === 'reader';
        const modal = document.createElement('div');
        modal.className = `tos-modal ${type === 'download' ? 'download-tos' : ''}${isReaderDownload ? ' reader-tos' : ''}`;
        modal.innerHTML = `
            <div class="tos-content" role="dialog" aria-modal="true" aria-labelledby="tosTitle" tabindex="-1">
                <div class="tos-header">
                    <h2 id="tosTitle">${type === 'download' ? 'DOWNLOAD' : 'SITE'} TERMS OF SERVICE</h2>
                </div>
                <div class="tos-body">
                    <h3>📋 IMPORTANT - PLEASE READ CAREFULLY</h3>
                    <p>By using LatticeVeil, you agree to the following terms. Please scroll through and read all sections before accepting.</p>
                    
                    <h3>1. ACCEPTANCE OF TERMS</h3>
                    <p>By accessing, downloading, or using LatticeVeil, you acknowledge that you have read, understood, and agree to be bound by these Terms of Service.</p>
                    
                    <h3>2. LICENSE GRANT</h3>
                    <p>LatticeVeil grants you a limited, non-exclusive, non-transferable, revocable license to use the Game for personal, non-commercial purposes.</p>
                    
                    <h3>3. RESTRICTIONS</h3>
                    <ul>
                        <li>You may not reverse engineer, decompile, or attempt to extract source code</li>
                        <li>You may not use the Game for commercial purposes without permission</li>
                        <li>You may not cheat, hack, exploit, or use automated tools</li>
                        <li>You may not distribute, sell, or license modified versions</li>
                    </ul>
                    
                    <h3>4. PRIVACY & DATA</h3>
                    <p>LatticeVeil is designed to collect minimal personal information:</p>
                    <ul>
                        <li><strong>No location tracking</strong></li>
                        <li><strong>No usage analytics</strong></li>
                        <li><strong>No marketing data</strong></li>
                        <li>Only essential account data if you choose to create one</li>
                    </ul>
                    
                    <h3>5. ONLINE SERVICES</h3>
                    <p>Online features use Epic Online Services (EOS). Your use is subject to Epic Games' terms and policies.</p>
                    
                    <h3>5b. MESSAGING SAFETY — MANDATORY RULES</h3>
                    <p><strong>Never share your password or any credentials.</strong> LatticeVeil staff, moderators, and developers will never ask for your password. Passwords or account credentials shared through Veilnet messages are done entirely at your own risk.</p>
                    <p><strong>Messaging is entirely private.</strong> Only you and the other member can read your direct messages, and staff do not monitor them. You must behave respectfully in all messages; harassment, spam, or inappropriate conduct may result in loss of messaging access.</p>
                    <p><strong>Never share personal information or financial details.</strong> A report option for messages is planned so inappropriate messages can be flagged for review; until then, use the Block option on a player's profile.</p>
                    
                    <h3>5c. NO LIABILITY FOR USER MESSAGING</h3>
                    <p><strong>LatticeVeil is not responsible for anything that happens as a result of messaging on the platform</strong> — including bad experiences, conflicts, mistakes, or harm related to any information you choose to share with other members. You use Veilnet messaging entirely at your own risk, and we cannot supervise private conversations.</p>
                    
                    <h3>6. INDEPENDENCE CLARIFICATION</h3>
                    <p>LatticeVeil is an independent project and is not affiliated with Minecraft, Trove, or other voxel games despite visual similarities.</p>
                    
                    <h3>7. SUPPORTER CONTRIBUTIONS</h3>
                    <p>PayPal donations are voluntary and non-refundable except for accidental payments (30-60 minute window).</p>
                    
                    <h3>8. FUTURE ADVERTISEMENTS</h3>
                    <p>Optional ads may be integrated to support free development, with family-friendly content and user control.</p>
                    
                    <h3>9. STARTER PACK FEATURES</h3>
                    <p>Optional starter items may be available for new players, balanced to maintain fair gameplay.</p>
                    
                    <h3>10. LAUNCHER UPDATES</h3>
                    <p>Automatic launcher updates will replace current version and assets without breaking saves.</p>
                    
                    <h3>11. DISCLAIMER</h3>
                    <p>The Game is provided "AS-IS" without warranties. We are not liable for damages arising from your use.</p>
                    
                    <h3>12. AGE REQUIREMENTS</h3>
                    <p>You must be at least 13 years old to use LatticeVeil. Users under 18 require parental consent.</p>
                    
                    <h3>📄 FULL POLICIES</h3>
                    <p>For complete details, please read our full policies:</p>
                    <ul>
                        <li><a href="/terms.html" target="_blank">Terms of Service</a></li>
                        <li><a href="/privacy.html" target="_blank">Privacy Policy</a></li>
                    </ul>
                </div>
                <div class="tos-footer">
                    <div class="tos-scroll-indicator">Please scroll through all terms before accepting</div>
                    <div class="tos-checkbox-container">
                        <label class="tos-checkbox" for="tos-checkbox-${type}">
                            <input type="checkbox" id="tos-checkbox-${type}">
                            <span>I have read and agree to the Terms of Service and Privacy Policy</span>
                        </label>
                    </div>
                    <div class="tos-buttons">
                        <button class="tos-btn" id="view-full-terms-${type}" onclick="window.open('/terms.html', '_blank')">
                            View Full Terms
                        </button>
                        <button class="tos-btn accept" id="accept-tos-${type}" disabled>
                            Accept & Continue
                        </button>
                    </div>
                </div>
            </div>
        `;

        let onKeyDown = null;
        if (isReaderDownload) {
            // The reader download gate is the reader's own agreement, not the
            // game's or the Windows installer's.
            modal.querySelector('.tos-body').innerHTML = DOWNLOAD_TERMS_HTML;

            const closeBtn = document.createElement('button');
            closeBtn.type = 'button';
            closeBtn.className = 'tos-close';
            closeBtn.setAttribute('aria-label', 'Close download terms');
            closeBtn.innerHTML = '&times;';
            closeBtn.addEventListener('click', () => modal.remove());
            modal.querySelector('.tos-header').appendChild(closeBtn);

            // The reader agreement is the whole gate; do not offer the game's
            // full terms as if they were the reader's. The body already links
            // the site Privacy Policy where relevant.
            const fullTermsBtn = modal.querySelector(`#view-full-terms-${type}`);
            if (fullTermsBtn) fullTermsBtn.remove();
            const agreeText = modal.querySelector('.tos-checkbox span');
            if (agreeText) agreeText.textContent = 'I have read and agree to the LatticeVeil Reader download terms.';
            const acceptButton = modal.querySelector(`#accept-tos-${type}`);
            if (acceptButton) acceptButton.textContent = 'Accept & Download';

            modal.addEventListener('click', (event) => {
                if (event.target === modal) modal.remove();
            });
            onKeyDown = (event) => {
                if (event.key === 'Escape') modal.remove();
            };
            document.addEventListener('keydown', onKeyDown);
        }

        // Setup scroll tracking with mobile support
        const body = modal.querySelector('.tos-body');
        const checkboxContainer = modal.querySelector('.tos-checkbox-container');
        const checkbox = modal.querySelector(`#tos-checkbox-${type}`);
        const acceptBtn = modal.querySelector(`#accept-tos-${type}`);
        
        let hasScrolledToBottom = false;
        
        // Initially disable checkbox
        checkbox.disabled = true;
        checkbox.style.opacity = '0.5';
        checkbox.style.cursor = 'not-allowed';
        
        function checkScrollComplete() {
            const scrollThreshold = body.scrollHeight - body.clientHeight - 50;
            if (body.scrollTop >= scrollThreshold) {
                hasScrolledToBottom = true;
                modal.querySelector('.tos-scroll-indicator').style.display = 'none';
                // Enable checkbox
                checkbox.disabled = false;
                checkbox.style.opacity = '1';
                checkbox.style.cursor = 'pointer';
                updateAcceptButton();
            }
        }
        
        // Enable accept button when checkbox is checked AND scroll requirement is met
        function updateAcceptButton() {
            const canAccept = checkbox.checked && hasScrolledToBottom;
            acceptBtn.disabled = !canAccept;
            if (!acceptBtn.disabled) {
                acceptBtn.style.opacity = '1';
                acceptBtn.style.transform = 'scale(1.05)';
                // Hide scroll indicator when both conditions are met
                modal.querySelector('.tos-scroll-indicator').style.display = 'none';
            } else {
                acceptBtn.style.opacity = '0.5';
                acceptBtn.style.transform = 'scale(1)';
                // Show scroll indicator if not scrolled to bottom
                if (!hasScrolledToBottom) {
                    modal.querySelector('.tos-scroll-indicator').style.display = 'block';
                }
            }
        }

        // Multiple scroll event listeners for better mobile support
        body.addEventListener('scroll', checkScrollComplete);
        body.addEventListener('touchmove', checkScrollComplete);
        body.addEventListener('touchend', checkScrollComplete);

        // The <label for> wrapper gives the whole row one native tap target on
        // every platform (including iOS Safari, where JS preventDefault on
        // touchend cancels the click that would toggle the checkbox). No touch
        // or container click handlers are needed — adding any that call
        // preventDefault swallows taps or double-toggles on mobile.
        checkbox.addEventListener('change', updateAcceptButton);

        // Also check checkbox state and scroll status periodically (fallback for mobile)
        const checkboxInterval = setInterval(() => {
            checkScrollComplete(); // Check scroll status
            updateAcceptButton(); // Update button state
        }, 200);

        // Clear interval when modal is removed
        const previousFocus = document.activeElement;
        const originalRemove = modal.remove;
        modal.remove = function() {
            clearInterval(checkboxInterval);
            if (onKeyDown) document.removeEventListener('keydown', onKeyDown);
            originalRemove.call(modal);
            if (previousFocus && document.contains(previousFocus) &&
                typeof previousFocus.focus === 'function' && previousFocus.offsetParent !== null) {
                previousFocus.focus();
            }
        };

        // Accept button handler
        acceptBtn.addEventListener('click', () => {
            if (type === 'download') {
                this.downloadAccepted = true;
                localStorage.setItem('latticeveil_download_tos_accepted', 'true');
            } else {
                this.accepted = true;
                this.acceptedVersion = TOS_VERSION;
                localStorage.setItem('latticeveil_tos_accepted', TOS_VERSION);
            }
            
            if (type === 'download') {
                // Start the download and close only the terms modal. Reloading
                // here used to throw the reader off the chapter they were on.
                this.proceedWithDownload();
                setTimeout(() => {
                    if (modal.parentNode) modal.remove();
                }, 300);
            } else {
                // For site TOS, close immediately
                modal.remove();
            }
        });

        return modal;
    }

    setupDownloadTOS() {
        // Intercept main download button specifically
        const mainDownloadBtn = document.getElementById('main-download-btn');
        const usesCustomDownloadHandler = mainDownloadBtn?.getAttribute('onclick')?.includes('handleDownload');
        if (mainDownloadBtn && !usesCustomDownloadHandler) {
            const originalHref = mainDownloadBtn.href;
            
            mainDownloadBtn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                
                if (!this.downloadAccepted) {
                    const downloadData = { 
                        button: mainDownloadBtn, 
                        originalHref: originalHref,
                        url: 'https://github.com/latticeveil/latticeveil.github.io/releases/download/v12.0.0/LatticeVeilInstaller.exe',
                        filename: 'LatticeVeilInstaller.exe'
                    };
                    this.pendingDownload = downloadData;
                    this.showDownloadTOS();
                } else {
                    // Direct download without TOS if already accepted (though we reset it every time)
                    const tempLink = document.createElement('a');
                    tempLink.href = 'https://github.com/latticeveil/latticeveil.github.io/releases/download/v12.0.0/LatticeVeilInstaller.exe';
                    tempLink.download = 'LatticeVeilInstaller.exe';
                    tempLink.style.display = 'none';
                    document.body.appendChild(tempLink);
                    tempLink.click();
                    setTimeout(() => {
                        document.body.removeChild(tempLink);
                    }, 100);
                }
            });
        }
        
        // Also handle any other download links as fallback
        const downloadLinks = document.querySelectorAll('a[href*="download"], a[href*="release"]');
        downloadLinks.forEach(link => {
            const usesCustomDownloadHandler = link.getAttribute('onclick')?.includes('handleDownload');
            if (link.id !== 'main-download-btn' && !usesCustomDownloadHandler) {
                const originalHref = link.href;
                
                link.addEventListener('click', (e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    
                    if (!this.downloadAccepted) {
                        const downloadData = { 
                            button: link, 
                            originalHref: originalHref,
                            url: originalHref,
                            filename: 'LatticeVeilInstaller.exe'
                        };
                        this.pendingDownload = downloadData;
                        this.showDownloadTOS();
                    } else {
                        // Direct download without navigation
                        const tempLink = document.createElement('a');
                        tempLink.href = originalHref;
                        tempLink.download = 'LatticeVeilInstaller.exe';
                        tempLink.style.display = 'none';
                        document.body.appendChild(tempLink);
                        tempLink.click();
                        setTimeout(() => {
                            document.body.removeChild(tempLink);
                        }, 100);
                    }
                });
            }
        });
    }

    setupGoogleAuthTOS() {
        // This would be called after Google OAuth success
        window.showGoogleAuthTOS = () => {
            if (!this.accepted) {
                this.showSiteTOS();
            }
        };
    }

    proceedWithDownload() {
        if (this.pendingDownload) {
            const { url, filename, button, originalHref } = this.pendingDownload;
            
            if (url && filename) {
                // Force download using temporary link - NO PAGE NAVIGATION
                const tempLink = document.createElement('a');
                tempLink.href = url;
                tempLink.download = filename;
                tempLink.style.display = 'none';
                document.body.appendChild(tempLink);
                
                // Use click() to trigger download without navigation
                tempLink.click();
                
                // Mark download as initiated
                this.downloadInitiated = true;
                
                // Clean up after a longer delay to ensure download starts
                setTimeout(() => {
                    document.body.removeChild(tempLink);
                }, 500);
                
            } else if (originalHref) {
                // Fallback to original method (this might navigate)
                const tempLink = document.createElement('a');
                tempLink.href = originalHref;
                tempLink.download = filename || 'LatticeVeilInstaller.exe';
                tempLink.style.display = 'none';
                document.body.appendChild(tempLink);
                tempLink.click();
                this.downloadInitiated = true;
                setTimeout(() => {
                    document.body.removeChild(tempLink);
                }, 500);
            }
            
            this.pendingDownload = null;
        }
    }

    // Method to reset TOS acceptance (for testing or policy updates)
    resetAcceptance() {
        this.accepted = false;
        this.downloadAccepted = false;
        this.acceptedVersion = null;
        localStorage.removeItem('latticeveil_tos_accepted');
        localStorage.removeItem('latticeveil_download_tos_accepted');
    }
}

// Initialize TOS system. The download sheet on reader pages loads this file
// after the page is ready, when DOMContentLoaded will not fire again.
function initTOSAcceptance() {
    if (typeof window.tosAcceptance === 'undefined') {
        window.tosAcceptance = new TOSAcceptance();
    }
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initTOSAcceptance);
} else {
    initTOSAcceptance();
}

// Export for use in other scripts
if (typeof module !== 'undefined' && module.exports) {
    module.exports = TOSAcceptance;
}
} // End of conditional block
