# Manual password-reset screenshots

The reset workflow runs for the client and admin sites. The public site has no
Forgot Password option, so its regular crawl is unchanged.

```text
manual-input/
|-- client/forgot-password/
`-- admin/forgot-password/
```

After the reset email is sent, save the Outlook screenshots in that site's
folder:

- `004-reset-email.png`
- `005-reset-password-page.png` (optional manual fallback)

The older names `reset-email.png` and `reset-password-page.png` are accepted.
The crawler does not open Outlook. On the first run it submits the Forgot
Password request and saves the resulting page. It processes the supplied email
screenshot into step 003. If the optional reset-page screenshot is present, it
is copied into step 004 as a fallback.

To open and crawl the live page behind the email's Reset password button, copy
the button's link target from the email and set
`CLIENT_RESET_PASSWORD_URL` or `ADMIN_RESET_PASSWORD_URL` in `.env`. Then rerun
that site's crawler. A PNG does not contain the button's hyperlink target. When
a reset URL is configured, the crawler does not send another reset request, so
the link from the previous run is not invalidated. Reset links expire quickly;
use the current link.

Client and admin use the configured login email as the reset email. Set
`CLIENT_FORGOT_PASSWORD_EMAIL` or `ADMIN_FORGOT_PASSWORD_EMAIL` only to override
the corresponding login email. The crawler captures the reset page and returns
to login; it does not submit a new password. It then continues with the
configured login credentials and regular site crawl.

Run sites individually for the manual handoff:

```text
node crawler.js client
node crawler.js admin
```

The output flow uses `001-forgot-password`, `002-email-submitted`,
`003-reset-email`, and `004-reset-password`, followed by the normal login and
site crawl. The reset-email image is saved as `003-reset-email.png`; the manual
reset-page fallback is saved as `004-reset-password.png`. Tesseract OCR is used
if installed; otherwise JSON is still created with OCR marked unavailable and
empty extracted fields. If a reset link expires, request a new one, then rerun
with its fresh URL configured.

Reset tokens and URL query strings are stripped from workflow JSON. Manual
screenshots are ignored by git.
