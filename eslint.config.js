import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: ['dist/**/*', 'node_modules/**/*', 'public/**/*', 'scripts/**/*', 'server.js', 'firestore.rules.test.ts']
  },
  firebaseRulesPlugin.configs['flat/recommended']
];
