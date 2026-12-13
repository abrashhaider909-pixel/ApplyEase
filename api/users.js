import { createClient } from '@supabase/supabase-js';

const PROFILE_COLUMNS = [
  'id',
  'name',
  'email',
  'role',
  'avatar_url',
  'registration_number',
  'department',
  'designation',
  'phone',
  'semester',
  'hostel_room',
  'active',
  'deleted_at',
  'created_at'
].join(',');

function send(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

function cleanText(value, maxLength) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

function profileFields(input) {
  const role = input?.role;
  if (!['student', 'staff', 'admin'].includes(role)) {
    throw new Error('Choose a valid account role.');
  }
  const name = cleanText(input?.name, 160);
  const email = cleanText(input?.email, 254).toLowerCase();
  if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Enter a name and a valid email address.');
  }
  return {
    name,
    email,
    role,
    avatar_url: typeof input?.avatarUrl === 'string' ? input.avatarUrl.slice(0, 300000) : null,
    registration_number: cleanText(input?.registrationNumber, 100) || null,
    department: cleanText(input?.department, 160),
    designation: cleanText(input?.designation, 160) || null,
    phone: cleanText(input?.phone, 80),
    semester: cleanText(input?.semester, 100) || null,
    hostel_room: cleanText(input?.hostelRoom, 100) || null,
    active: input?.active !== false
  };
}

function requiredCredentials() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.VITE_SUPABASE_URL || '';
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
  if (!url || !key || key.startsWith('NEXT_PUBLIC_') || key.startsWith('VITE_')) return null;
  return { url, key };
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST');
    return send(res, 405, { error: 'method_not_allowed' });
  }

  const credentials = requiredCredentials();
  if (!credentials) {
    return send(res, 503, {
      error: 'Server account provisioning is not configured. Set SUPABASE_SERVICE_ROLE_KEY in the server environment.'
    });
  }

  const token = /^Bearer\s+(.+)$/i.exec(req.headers.authorization || '')?.[1];
  if (!token) return send(res, 401, { error: 'Sign in with an administrator account.' });

  const admin = createClient(credentials.url, credentials.key, {
    auth: { persistSession: false, autoRefreshToken: false }
  });

  try {
    const { data: authData, error: authError } = await admin.auth.getUser(token);
    if (authError || !authData.user) return send(res, 401, { error: 'Your sign-in session is invalid or expired.' });

    const { data: actor, error: actorError } = await admin
      .from('profiles')
      .select('id,role,active,deleted_at')
      .eq('auth_user_id', authData.user.id)
      .maybeSingle();
    if (actorError) return send(res, 503, { error: 'Could not verify the administrator profile.' });
    if (!actor || actor.role !== 'admin' || !actor.active || actor.deleted_at) {
      return send(res, 403, { error: 'Administrator access is required for account management.' });
    }

    const body = req.body && typeof req.body === 'object' ? req.body : {};
    if (body.action === 'create') {
      const password = typeof body.password === 'string' ? body.password : '';
      if (password.length < 12) {
        return send(res, 400, { error: 'Use an initial password with at least 12 characters.' });
      }
      let fields;
      try {
        fields = profileFields(body.profile);
      } catch (error) {
        return send(res, 400, { error: error.message });
      }

      const { data: createdAuth, error: createError } = await admin.auth.admin.createUser({
        email: fields.email,
        password,
        email_confirm: true
      });
      if (createError || !createdAuth.user) {
        return send(res, 400, { error: createError?.message || 'Supabase Auth could not create the account.' });
      }

      const row = {
        id: createdAuth.user.id,
        auth_user_id: createdAuth.user.id,
        ...fields
      };
      const { data: profile, error: profileError } = await admin
        .from('profiles')
        .insert(row)
        .select(PROFILE_COLUMNS)
        .single();
      if (profileError) {
        await admin.auth.admin.deleteUser(createdAuth.user.id);
        return send(res, 400, { error: 'The account was created but its ApplyEase profile could not be saved.' });
      }
      return send(res, 201, { profile });
    }

    const id = cleanText(body.id, 100);
    if (!id) return send(res, 400, { error: 'A profile ID is required.' });

    const { data: target, error: targetError } = await admin
      .from('profiles')
      .select('id,email,auth_user_id,active,deleted_at')
      .eq('id', id)
      .maybeSingle();
    if (targetError) return send(res, 503, { error: 'Could not load the requested profile.' });
    if (!target || target.deleted_at || !target.auth_user_id) {
      return send(res, 404, { error: 'The requested account was not found.' });
    }

    if (body.action === 'update') {
      let fields;
      try {
        fields = profileFields(body.profile);
      } catch (error) {
        return send(res, 400, { error: error.message });
      }
      const password = typeof body.password === 'string' ? body.password : '';
      if (password && password.length < 12) {
        return send(res, 400, { error: 'A new password must have at least 12 characters.' });
      }

      const authChanges = {};
      if (fields.email !== target.email) {
        authChanges.email = fields.email;
        authChanges.email_confirm = true;
      }
      if (password) authChanges.password = password;
      if (Object.keys(authChanges).length) {
        const { error } = await admin.auth.admin.updateUserById(target.auth_user_id, authChanges);
        if (error) return send(res, 400, { error: error.message });
      }

      const { data: profile, error } = await admin
        .from('profiles')
        .update(fields)
        .eq('id', id)
        .select(PROFILE_COLUMNS)
        .single();
      if (error) return send(res, 400, { error: 'The Auth account changed, but the profile update failed.' });
      return send(res, 200, { profile });
    }

    if (body.action === 'delete') {
      if (target.id === actor.id) return send(res, 400, { error: 'You cannot remove your own administrator account.' });
      const { error: disableError } = await admin
        .from('profiles')
        .update({ active: false, deleted_at: new Date().toISOString() })
        .eq('id', id);
      if (disableError) return send(res, 400, { error: 'The profile could not be deactivated.' });

      const { error: deleteError } = await admin.auth.admin.deleteUser(target.auth_user_id);
      if (deleteError) {
        return send(res, 502, { error: 'The profile was deactivated, but Supabase Auth could not remove its account.' });
      }
      return send(res, 200, { ok: true });
    }

    return send(res, 400, { error: 'Unknown account-management action.' });
  } catch {
    return send(res, 500, { error: 'The account-management request failed.' });
  }
}
