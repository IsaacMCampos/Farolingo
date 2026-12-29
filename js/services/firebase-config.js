import { registerOnAG } from '../env.js';

/** Configuração do projeto Firebase (chaves públicas de um app web). */
export const firebaseConfig = {
  apiKey: 'AIzaSyD6EtGPppRP1gDJ8EjU1JHf59eL3NxckCw',
  authDomain: 'farolingo.firebaseapp.com',
  projectId: 'farolingo',
  storageBucket: 'farolingo.firebasestorage.app',
  messagingSenderId: '380565879393',
  appId: '1:380565879393:web:36189b8cefd3d7b8ab8820',
  measurementId: 'G-6HGFCGJB5C',
};
registerOnAG({ firebaseConfig });