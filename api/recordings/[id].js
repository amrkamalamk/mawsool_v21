
/**
 * Vercel Serverless Function: Interaction Recording Proxy
 * Path: /api/recordings/[id].js
 * 
 * Flow: 
 * 1. Authenticate with Genesys Cloud UAE (mec1.pure.cloud) using Client Credentials.
 * 2. Fetch recording metadata for the conversation.
 * 3. Identify an AVAILABLE recording with media.
 * 4. Resolve the temporary media URI.
 * 5. Stream raw audio bytes to the client with correct headers.
 */

export default async function handler(req, res) {
  const { id } = req.query; // This is the Conversation ID
  const REGION = 'mec1.pure.cloud';
  
  const clientId = process.env.GENESYS_CLIENT_ID;
  const clientSecret = process.env.GENESYS_CLIENT_SECRET;

  if (!clientId || !clientSecret) {
    return res.status(500).json({ 
      error: 'OAuth failure', 
      message: 'GENESYS_CLIENT_ID or GENESYS_CLIENT_SECRET environment variables are not configured.' 
    });
  }

  try {
    // 1. Get OAuth Token
    const authHeader = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
    const authRes = await fetch(`https://login.${REGION}/oauth/token`, {
      method: 'POST',
      headers: {
        'Authorization': `Basic ${authHeader}`,
        'Content-Type': 'application/x-www-form-urlencoded'
      },
      body: 'grant_type=client_credentials'
    });

    if (!authRes.ok) {
      const err = await authRes.json();
      return res.status(500).json({ error: 'OAuth failure', message: err.error_description || 'Failed to get token' });
    }
    const { access_token } = await authRes.json();

    // 2. Fetch Recordings for Conversation
    const recsRes = await fetch(`https://api.${REGION}/api/v2/conversations/${id}/recordings`, {
      headers: { 'Authorization': `Bearer ${access_token}` }
    });

    if (!recsRes.ok) {
      if (recsRes.status === 404) {
        return res.status(200).json({ recordings: [], message: "No playable recordings found for this criteria today" });
      }
      throw new Error(`Genesys API unreachable: ${recsRes.status}`);
    }

    const recordings = await recsRes.json();
    const recList = Array.isArray(recordings) ? recordings : [recordings];
    
    // 3. Find first AVAILABLE recording with media
    const availableRec = recList.find(r => r.state === 'AVAILABLE' && r.mediaUris && Object.keys(r.mediaUris).length > 0);

    if (!availableRec) {
      return res.status(200).json({ recordings: [], message: "No playable recordings found for this criteria today" });
    }

    // 4. Resolve Media URI (MP3 format preferred for browser compat)
    const mediaRes = await fetch(`https://api.${REGION}/api/v2/conversations/${id}/recordings/${availableRec.id}?format=MP3`, {
      headers: { 'Authorization': `Bearer ${access_token}` }
    });

    if (!mediaRes.ok) {
      if (mediaRes.status === 202) {
        return res.status(200).json({ recordings: [], message: "Recording not yet generated" });
      }
      throw new Error(`Media resolution failed: ${mediaRes.status}`);
    }

    const mediaData = await mediaRes.json();
    const mediaUri = mediaData.mediaUri || (mediaData.mediaUris && Object.values(mediaData.mediaUris)[0].uri);

    if (!mediaUri) {
      return res.status(200).json({ recordings: [], message: "No playable recordings found for this criteria today" });
    }

    // 5. Stream Raw Audio
    const audioStreamRes = await fetch(mediaUri);
    if (!audioStreamRes.ok) {
      throw new Error(`Stream source unreachable: ${audioStreamRes.status}`);
    }

    const contentType = audioStreamRes.headers.get('content-type') || 'audio/mpeg';
    const contentLength = audioStreamRes.headers.get('content-length');

    res.setHeader('Content-Type', contentType);
    if (contentLength) res.setHeader('Content-Length', contentLength);
    res.setHeader('Cache-Control', 'no-cache');

    const arrayBuffer = await audioStreamRes.arrayBuffer();
    return res.send(Buffer.from(arrayBuffer));

  } catch (error) {
    console.error('Recording Proxy Error:', error);
    return res.status(500).json({ error: 'Genesys API unreachable', message: error.message });
  }
}
