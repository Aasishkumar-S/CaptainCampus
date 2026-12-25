import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  browserLocalPersistence, browserSessionPersistence, onIdTokenChanged, setPersistence,
  signInWithEmailAndPassword, signOut as firebaseSignOut, type User as FirebaseUser,
} from 'firebase/auth';
import { doc, getDocFromServer } from 'firebase/firestore';
import { useQueryClient } from '@tanstack/react-query';
import type { UserProfile } from '@captain-campus/shared_types';
import { auth, db } from '../lib/firebase';
import { adminProfile, classifySessionError, signInMessage, type SessionStatus } from '../lib/adminSession';

export interface AuthContextValue {
  user: FirebaseUser | null;
  userProfile: UserProfile | null;
  status: SessionStatus;
  isLoading: boolean;
  isAdmin: boolean;
  signIn: (email: string, password: string, remember: boolean) => Promise<void>;
  signOut: () => Promise<void>;
  retry: () => Promise<void>;
  error: string | null;
}

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<FirebaseUser | null>(null);
  const [userProfile, setProfile] = useState<UserProfile | null>(null);
  const [status, setStatus] = useState<SessionStatus>('loading');
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const checkedUid = useRef<string | null>(null);

  const verify = useCallback(async (current: FirebaseUser | null) => {
    const check = ++generation.current;
    const changedUser = checkedUid.current !== (current?.uid ?? null);
    if (changedUser) {
      queryClient.clear();
      checkedUid.current = current?.uid ?? null;
    }
    setUser(current);
    setProfile(null);
    setError(null);
    setStatus(current ? 'loading' : 'signed-out');
    if (!current) return;

    try {
      if (changedUser) await current.getIdToken(true);
      if (check !== generation.current) return;
      const snapshot = await getDocFromServer(doc(db, 'users', current.uid));
      if (check !== generation.current) return;
      const profile = adminProfile(current, snapshot.data());
      if (!profile) {
        queryClient.clear();
        setStatus('unauthorized');
        setError('This account does not have active admin access.');
        return;
      }
      setProfile(profile);
      setStatus('authorized');
    } catch (failure) {
      if (check !== generation.current) return;
      const result = classifySessionError(failure);
      if (result.status === 'unauthorized') queryClient.clear();
      setStatus(result.status);
      setError(result.message);
    }
  }, [queryClient]);

  const retry = useCallback(async () => {
    const current = auth.currentUser;
    if (!current) return verify(null);
    const check = ++generation.current;
    setProfile(null);
    setStatus('loading');
    setError(null);
    try {
      await current.getIdToken(true);
      if (auth.currentUser?.uid === current.uid && generation.current === check) await verify(current);
    } catch (failure) {
      if (check !== generation.current || auth.currentUser?.uid !== current.uid) return;
      const result = classifySessionError(failure);
      if (result.status === 'unauthorized') queryClient.clear();
      setStatus(result.status);
      setError(result.message);
    }
  }, [queryClient, verify]);

  useEffect(() => {
    const unsubscribe = onIdTokenChanged(auth, (current) => void verify(current));
    const reconnect = () => { if (auth.currentUser) void retry(); };
    window.addEventListener('online', reconnect);
    return () => {
      generation.current++;
      unsubscribe();
      window.removeEventListener('online', reconnect);
    };
  }, [retry, verify]);

  const signIn = async (email: string, password: string, remember: boolean) => {
    setError(null);
    try {
      await setPersistence(auth, remember ? browserLocalPersistence : browserSessionPersistence);
      await signInWithEmailAndPassword(auth, email, password);
    } catch (failure) {
      const message = signInMessage(failure);
      setStatus('signed-out');
      setError(message);
      throw new Error(message);
    }
  };

  const signOut = async () => {
    await firebaseSignOut(auth);
    await verify(null);
  };

  return <AuthContext.Provider value={{
    user, userProfile, status, isLoading: status === 'loading', isAdmin: status === 'authorized',
    error, signIn, signOut, retry,
  }}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used within an AuthProvider');
  return context;
}
