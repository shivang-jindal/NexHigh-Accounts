# Firebase

- **Project:** `nexhub-github` (all Nex sites share this project).
- **Hosting site:** https://nexhigh-accounts.web.app
- **Web app:** `NexHigh Accounts Web` (`1:558198861790:web:bb604aba9f626ba6c1b74f`).
- **Web config (public by design - the apiKey is not a secret):**
  ```js
  { apiKey: "AIzaSyARiystwHlevMcBQQRtmhn6ABlLz72Dzos", authDomain: "nexhub-github.firebaseapp.com",
    projectId: "nexhub-github", storageBucket: "nexhub-github.firebasestorage.app",
    messagingSenderId: "558198861790", appId: "1:558198861790:web:bb604aba9f626ba6c1b74f" }
  ```
- **Deploy:** `firebase deploy --only hosting:nexhigh-accounts --project nexhub-github`
  (`firebase.json` publishes `app/web`; add `"site": "nexhigh-accounts"` to its hosting block. The checked-in `.firebaserc` names `nexhigh-linux`, so pass `--project` explicitly.)
- **Authorized domains:** Firebase console -> Authentication -> Settings -> Authorized domains -> add `nexhigh-accounts.web.app`.
- **Project quota:** new Firebase projects cannot be created (the org is at its 9-project limit), so sites live inside existing projects.
