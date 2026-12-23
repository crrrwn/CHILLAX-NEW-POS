import { initializeApp } from "https://www.gstatic.com/firebasejs/10.13.0/firebase-app.js";
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager } from "https://www.gstatic.com/firebasejs/10.13.0/firebase-firestore.js";
import { getAuth, signInAnonymously, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.13.0/firebase-auth.js";

const firebaseConfig = {
  apiKey: "AIzaSyBvFxXhe-1nW6fEuHP_YzXJlDwgvm8jEQc",
  authDomain: "chillaxpos-470c3.firebaseapp.com",
  projectId: "chillaxpos-470c3",
  storageBucket: "chillaxpos-470c3.firebasestorage.app",
  messagingSenderId: "876620772801",
  appId: "1:876620772801:web:d660a4b52fa0f12965ab40",
  measurementId: "G-LV284YJK75",
};

export const app = initializeApp(firebaseConfig);
export const db = initializeFirestore(app, {
  experimentalForceLongPolling: true,
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
});
export const auth = getAuth(app);

export const authReady = new Promise((resolve, reject) => {
  let finished = false;
  const timeout = setTimeout(() => fail(new Error("Firebase sign-in timed out. Check your internet connection and Firebase Authentication settings.")), 12000);
  function done(user) { if (finished) return; finished = true; clearTimeout(timeout); resolve(user); }
  function fail(error) { if (finished) return; finished = true; clearTimeout(timeout); reject(error); }
  onAuthStateChanged(auth, (user) => {
    if (user) return done(user);
    signInAnonymously(auth).then(result => done(result.user)).catch(fail);
  }, fail);
});
