const express = require('express');
const multer = require('multer');
const cors = require('cors');
const { v4: uuidv4 } = require('uuid');
const fs = require('fs');
const path = require('path');
const ffmpeg = require('fluent-ffmpeg');

const app = express();
const PORT = 3000;

// Enable CORS for frontend
app.use(cors());
app.use(express.json());

// Setup multer for file uploads
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, '../recordings/');
    },
    filename: (req, file, cb) => {
        cb(null, Date.now() + '-' + file.originalname);
    }
});

const upload = multer({ storage });

// In-memory storage for sessions (in production, use a database)
const sessions = {};

/**
 * POST /create-session
 * Creates a new karaoke session with a selected beat
 * Body: { beatFile: "filename.mp3" }
 * Returns: { sessionId, beat, recordings: [] }
 */
/**
 * Helper: Find beat file in /beats or root directory
 */
function findBeatPath(beatFile) {
    // Check in /beats first
    let beatPath = path.join(__dirname, '../beats', beatFile);
    if (fs.existsSync(beatPath)) {
        return beatPath;
    }

    // Check in root directory
    beatPath = path.join(__dirname, '..', beatFile);
    if (fs.existsSync(beatPath)) {
        return beatPath;
    }

    return null;
}

app.post('/create-session', (req, res) => {
    try {
        const { beatFile } = req.body;

        // Validate beat file exists in either location
        const beatPath = findBeatPath(beatFile);
        if (!beatPath) {
            return res.status(400).json({ error: 'Beat file not found' });
        }

        const sessionId = uuidv4();

        // Create session directory for recordings
        const sessionDir = path.join(__dirname, '../recordings', sessionId);
        if (!fs.existsSync(sessionDir)) {
            fs.mkdirSync(sessionDir, { recursive: true });
        }

        // Store session data
        sessions[sessionId] = {
            id: sessionId,
            beat: beatFile,
            beatPath: beatPath,
            recordings: [],
            createdAt: new Date()
        };

        console.log(`✓ Session created: ${sessionId} with beat: ${beatFile}`);
        res.json({
            sessionId,
            beat: beatFile,
            recordings: []
        });
    } catch (error) {
        console.error('Error creating session:', error);
        res.status(500).json({ error: 'Failed to create session' });
    }
});

/**
 * POST /upload-recording
 * Uploads a recorded audio file to a session
 * Form-data: { sessionId, audio (file) }
 * Returns: { recordingId, recordings: all recordings in session }
 */
app.post('/upload-recording', upload.single('audio'), (req, res) => {
    try {
        const { sessionId } = req.body;

        if (!sessions[sessionId]) {
            return res.status(404).json({ error: 'Session not found' });
        }

        if (!req.file) {
            return res.status(400).json({ error: 'No audio file provided' });
        }

        // Move file to session directory
        const sessionDir = path.join(__dirname, '../recordings', sessionId);
        const recordingId = `recording-${Date.now()}-${uuidv4().slice(0, 8)}.wav`;
        const recordingPath = path.join(sessionDir, recordingId);

        fs.renameSync(req.file.path, recordingPath);

        // Add to session recordings list
        sessions[sessionId].recordings.push({
            id: recordingId,
            filename: recordingId,
            uploadedAt: new Date()
        });

        console.log(`✓ Recording uploaded: ${recordingId} to session: ${sessionId}`);

        res.json({
            recordingId,
            recordings: sessions[sessionId].recordings
        });
    } catch (error) {
        console.error('Error uploading recording:', error);
        res.status(500).json({ error: 'Failed to upload recording' });
    }
});

/**
 * GET /session/:id
 * Retrieves session information and generates/returns combined audio
 * Returns: { sessionId, beat, recordings: [...], combinedAudioUrl }
 */
app.get('/session/:id', (req, res) => {
    try {
        const { id } = req.params;

        if (!sessions[id]) {
            return res.status(404).json({ error: 'Session not found' });
        }

        const session = sessions[id];

        res.json({
            sessionId: id,
            beat: session.beat,
            recordings: session.recordings,
            createdAt: session.createdAt
        });
    } catch (error) {
        console.error('Error fetching session:', error);
        res.status(500).json({ error: 'Failed to fetch session' });
    }
});

/**
 * POST /generate-combined-audio
 * Combines all recordings with the beat track
 * Body: { sessionId }
 * Returns: { audioUrl }
 */
app.post('/generate-combined-audio', (req, res) => {
    try {
        const { sessionId } = req.body;

        if (!sessions[sessionId]) {
            return res.status(404).json({ error: 'Session not found' });
        }

        const session = sessions[sessionId];

        // If no recordings, return just the beat
        if (session.recordings.length === 0) {
            return res.json({
                audioUrl: `/download-beat/${sessionId}`,
                message: 'No recordings yet'
            });
        }

        const sessionDir = path.join(__dirname, '../recordings', sessionId);
        const outputPath = path.join(sessionDir, 'combined-final.wav');

        // Start with the beat
        let command = ffmpeg(session.beatPath);

        // Add all recordings as overlays
        session.recordings.forEach((recording, index) => {
            const recordingPath = path.join(sessionDir, recording.filename);
            command = command.input(recordingPath);
        });

        // Set audio filter to combine all tracks (mix them)
        const filterChart = buildFilterChart(session.recordings.length);
        command
            .audioFilter(filterChart)
            .on('error', (err) => {
                console.error('FFmpeg error:', err);
                res.status(500).json({ error: 'Failed to generate combined audio' });
            })
            .on('end', () => {
                console.log(`✓ Combined audio generated: ${sessionId}`);
                res.json({
                    audioUrl: `/download-audio/${sessionId}`,
                    message: 'Combined audio generated successfully'
                });
            })
            .save(outputPath);

    } catch (error) {
        console.error('Error generating combined audio:', error);
        res.status(500).json({ error: 'Failed to generate combined audio' });
    }
});

/**
 * GET /download-audio/:sessionId
 * Downloads the combined audio file
 */
app.get('/download-audio/:sessionId', (req, res) => {
    try {
        const { sessionId } = req.params;
        const filePath = path.join(__dirname, '../recordings', sessionId, 'combined-final.wav');

        if (!fs.existsSync(filePath)) {
            return res.status(404).json({ error: 'Audio file not found' });
        }

        res.download(filePath, `karaoke-${sessionId}.wav`);
    } catch (error) {
        console.error('Error downloading audio:', error);
        res.status(500).json({ error: 'Failed to download audio' });
    }
});

/**
 * GET /download-beat/:sessionId
 * Downloads just the beat file
 */
app.get('/download-beat/:sessionId', (req, res) => {
    try {
        const { sessionId } = req.params;

        if (!sessions[sessionId]) {
            return res.status(404).json({ error: 'Session not found' });
        }

        const beatPath = sessions[sessionId].beatPath;
        if (!fs.existsSync(beatPath)) {
            return res.status(404).json({ error: 'Beat file not found' });
        }

        res.download(beatPath);
    } catch (error) {
        console.error('Error downloading beat:', error);
        res.status(500).json({ error: 'Failed to download beat' });
    }
});

/**
 * GET /beats
 * Lists all available beats from /beats folder and root directory
 */
app.get('/beats', (req, res) => {
    try {
        const beats = [];

        // Search in /beats directory
        const beatsDir = path.join(__dirname, '../beats');
        if (fs.existsSync(beatsDir)) {
            fs.readdirSync(beatsDir)
                .filter(file => file.match(/\.(mp3|wav|m4a|flac)$/i))
                .forEach(file => {
                    beats.push({
                        name: file,
                        path: `/static/beats/${file}`
                    });
                });
        }

        // Search in root directory
        const rootDir = path.join(__dirname, '..');
        fs.readdirSync(rootDir)
            .filter(file => file.match(/\.(mp3|wav|m4a|flac)$/i))
            .forEach(file => {
                beats.push({
                    name: file,
                    path: `/beats-root/${file}`
                });
            });

        console.log(`✓ Found ${beats.length} beats total`);
        res.json(beats);
    } catch (error) {
        console.error('Error listing beats:', error);
        res.status(500).json({ error: 'Failed to list beats' });
    }
});

/**
 * GET /beats-root/:filename
 * Serves beat files from root directory
 */
app.get('/beats-root/:filename', (req, res) => {
    const filename = req.params.filename;

    // Security: only allow audio files
    if (!filename.match(/\.(mp3|wav|m4a|flac)$/i)) {
        return res.status(403).json({ error: 'Invalid file' });
    }

    const filePath = path.join(__dirname, '..', filename);

    // Security: prevent directory traversal
    if (!filePath.startsWith(path.join(__dirname, '..'))) {
        return res.status(403).json({ error: 'Access denied' });
    }

    if (!fs.existsSync(filePath)) {
        return res.status(404).json({ error: 'File not found' });
    }

    res.sendFile(filePath);
});

/**
 * Serve static files (beats from /beats folder and recordings)
 */
app.use('/static/beats', express.static(path.join(__dirname, '../beats')));
app.use('/recordings', express.static(path.join(__dirname, '../recordings')));

/**
 * Helper function to build ffmpeg filter chart for audio mixing
 * Combines beat (0) with all recordings (1, 2, 3, ...)
 */
function buildFilterChart(recordingCount) {
    if (recordingCount === 0) {
        return '[0:a]aformat=sample_rates=44100:channel_layouts=stereo[out:a]';
    }

    // Start: beat input [0:a]
    let filter = '[0:a]';

    // Add each recording with volume adjustment
    for (let i = 1; i <= recordingCount; i++) {
        filter += `[${i}:a]`;
    }

    // Mix all audio tracks
    filter += `amix=inputs=${recordingCount + 1}:duration=longest[a]`;
    filter += ';[a]aformat=sample_rates=44100:channel_layouts=stereo[out:a]';

    return filter;
}

// Start server
app.listen(PORT, () => {
    console.log(`
╔════════════════════════════════════════╗
║   Karaoke Chain Game Backend Ready!    ║
║   http://localhost:${PORT}                 ║
╚════════════════════════════════════════╝
  `);
});

module.exports = app;
