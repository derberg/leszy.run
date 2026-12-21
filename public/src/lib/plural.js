// The Polish count forms live with the registration rules (the edge functions use them too).
// Relative path, not the @registration alias, so node --test loads this file as well.
export { pluralPl, countPl } from '../../../supabase/functions/_shared/registration/plural.js'
