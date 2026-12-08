# Matdaan PWA starter

This is a new standalone static prototype, not a recovered earlier source package or a production voter database. The existing root index.html is unchanged. All sample records are fictional.

## Run locally
From repository root, run `python3 -m http.server 8080` then open http://localhost:8080/pwa/index.html. Service workers require localhost or HTTPS. Open once online, wait for the service worker to activate, then reload offline. Try DEMO-001 or नमूना एक. Browser install support varies; production should include PNG icons and device testing.

## Implemented
Responsive bilingual demo, exact-match sample lookup, safe text rendering, network status, clear action, manifest and static-only service worker cache.

## Not implemented
Production authentication, server-enforced subscription issuance/revocation, admin panel, private database, validated Excel import, banner management, slip generation and sharing, production build/deployment. Do not publish real electoral rolls or personal data to this public repository or cache real records in the service worker. Offline access to protected data requires legal/privacy review; immediate remote revocation is impossible while disconnected.

## Verification
Source uploaded for review; browser, install, and offline behavior have not been tested in this environment. Test before deploying. Keep main unchanged.
