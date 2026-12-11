/**
 * draw.js — AI Drawing with ml5 SketchRNN
 *
 * Algorithm:
 *  1. User draws on the canvas with the mouse/touch.
 *  2. When the pen lifts, the whole drawing so far (user and earlier AI
 *     strokes, in the order they were drawn, simplified with RDP) is fed
 *     to SketchRNN as a seed, so the model's state reflects the sketch.
 *  3. The model then continues *that* sketch from the last pen position,
 *     adding a few strokes in the style of its training category (e.g. a
 *     cat face gets whiskers or ears), capped so it complements the
 *     drawing instead of redrawing it.
 *
 * Controls (LabUtils panel):
 *  - Brush size (1–8px, default 3)
 *  - Stroke color: dark | accent | auto
 *  - Temperature (0.2–1.0, default 0.65)
 *  - Model: cat | face | yoga
 *  - Play/Pause AI continuation
 *  - Buttons: Clear (R), Undo (Ctrl+Z), Save PNG (S), Fullscreen (F)
 *
 * Notes:
 *  - ml5.sketchRNN is loaded in preload().
 *  - Loading overlay (#model-loading-overlay) is hidden on model ready.
 *  - Play/Pause only controls AI generation; user can always draw.
 *  - Start with AI paused if reducedMotion.
 */

(function () {
 'use strict';

 /* ── Overlay helpers ─────────────────────────────────────────── */
 const overlay   = document.getElementById('model-loading-overlay');
 const loadSubtext = document.getElementById('load-subtext');

 function showOverlay(msg) {
  if (!overlay) return;
  if (loadSubtext && msg) loadSubtext.textContent = msg;
  overlay.classList.remove('hidden');
 }

 function hideOverlay() {
  if (!overlay) return;
  overlay.classList.add('hidden');
  // Remove from DOM after transition so it doesn't block interaction
  setTimeout(() => { if (overlay.parentNode) overlay.parentNode.removeChild(overlay); }, 500);
 }

 function showError(msg) {
  if (!overlay) return;
  overlay.classList.remove('hidden');
  const spinner = overlay.querySelector('.loading-spinner');
  if (spinner) spinner.style.display = 'none';
  const label = overlay.querySelector('.load-label');
  if (label) label.textContent = 'Model failed to load';
  if (loadSubtext) loadSubtext.textContent = msg || 'Check console for details.';
 }

 /* ─────────────────────────────────────────────────────────────── */
 new p5(function (p) {

  /* ── State ──────────────────────────────────────────────────── */
  let sketchRNN  = null;   // ml5 model instance
  let modelReady  = false;
  let currentModel = 'cat';

  let brushSize  = 3;
  let strokeColorMode = 'auto'; // 'dark' | 'accent' | 'auto'
  let temperature = 0.65;
  let aiEnabled  = false;  // Play/Pause AI continuation

  let isDrawing  = false;  // user currently drawing
  let userStrokes = [];    // array of stroke arrays [{x,y}]
  let currentStroke = [];   // points in progress
  let aiStrokes  = [];    // array of AI-generated stroke arrays
  let currentAiStroke = [];  // points in progress from AI
  let isGenerating = false;  // AI currently generating
  let timeline   = [];    // every finished stroke, user and AI, in drawing order
  let generationId = 0;    // bumps on stop/clear so stale model callbacks are ignored

  let reducedMotion = false;

  // Theme colours
  let clrBg, clrFg, clrAccent1, clrFgMuted, clrAccentText;

  /* ── p5 Lifecycle ───────────────────────────────────────────── */
  p.preload = function () {
   showOverlay('Fetching SketchRNN weights…');
   try {
    sketchRNN = ml5.sketchRNN(currentModel, onModelReady);
   } catch (e) {
    console.error('ml5 sketchRNN load error:', e);
    showError(String(e));
   }
  };

  p.setup = function () {
   reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

   const container = document.getElementById('sketch-container');
   const cnv = LabUtils.createCanvas(p, container);
   cnv.elt.setAttribute('aria-label', 'AI drawing canvas — draw with mouse or touch');

   refreshTheme();
   p.background(clrBg);

   // Start AI paused under reduced motion
   aiEnabled = !reducedMotion;

   buildPanel();
   buildHelp();
   LabUtils.createFullscreenBtn(container);
   LabUtils.bindKeys(p, {
    'r': clearCanvas,
    'R': clearCanvas,
    'f': () => LabUtils.initFullscreen(container),
    'F': () => LabUtils.initFullscreen(container),
    's': () => LabUtils.exportPNG(cnv, 'ai-drawing'),
    'S': () => LabUtils.exportPNG(cnv, 'ai-drawing'),
    ' ': toggleAI,
   });
   // Ctrl+Z undo
   document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'z') {
     e.preventDefault();
     undoLastStroke();
    }
   });

   LabUtils.syncTheme(() => {
    refreshTheme();
    redrawAll();
   });
   LabUtils.initVisibilityPause(p);
   p.noLoop(); // only draw on events / AI step
  };

  /* ── Mouse drawing ──────────────────────────────────────────── */
  p.mousePressed = function (event) {
   // p5 listens on the whole window. Ignore presses on the control panel,
   // help, or top bar, and don't return false for them: that would cancel
   // the click and make sliders and dropdowns unusable.
   if (!LabUtils.isCanvasEvent(event, p) || isOutsideCanvas()) return;
   if (isGenerating) stopGeneration();
   isDrawing = true;
   currentStroke = [{ x: p.mouseX, y: p.mouseY }];
   return false;
  };

  p.mouseDragged = function () {
   if (!isDrawing) return;
   currentStroke.push({ x: p.mouseX, y: p.mouseY });
   // Draw incrementally
   p.stroke(getCurrentStrokeColor());
   p.strokeWeight(brushSize);
   p.noFill();
   const len = currentStroke.length;
   if (len >= 2) {
    const a = currentStroke[len - 2];
    const b = currentStroke[len - 1];
    p.line(a.x, a.y, b.x, b.y);
   }
   return false;
  };

  p.mouseReleased = function () {
   if (!isDrawing) return;
   isDrawing = false;
   if (currentStroke.length > 1) {
    addUserStroke(currentStroke.slice());
    if (aiEnabled && modelReady) triggerAI();
   }
   currentStroke = [];
   return false;
  };

  /* ── Touch drawing ──────────────────────────────────────────── */
  p.touchStarted = function (event) {
   if (p.touches.length === 0 || !LabUtils.isCanvasEvent(event, p)) return;
   if (isGenerating) stopGeneration();
   isDrawing = true;
   const t = p.touches[0];
   currentStroke = [{ x: t.x, y: t.y }];
   return false;
  };

  p.touchMoved = function () {
   if (!isDrawing || p.touches.length === 0) return;
   const t = p.touches[0];
   currentStroke.push({ x: t.x, y: t.y });
   p.stroke(getCurrentStrokeColor());
   p.strokeWeight(brushSize);
   p.noFill();
   const len = currentStroke.length;
   if (len >= 2) {
    const a = currentStroke[len - 2];
    const b = currentStroke[len - 1];
    p.line(a.x, a.y, b.x, b.y);
   }
   return false;
  };

  p.touchEnded = function () {
   if (!isDrawing) return;
   isDrawing = false;
   if (currentStroke.length > 1) {
    addUserStroke(currentStroke.slice());
    if (aiEnabled && modelReady) triggerAI();
   }
   currentStroke = [];
   return false;
  };

  p.windowResized = function () {
   const container = document.getElementById('sketch-container');
   LabUtils.createCanvas(p, container);
   redrawAll();
  };

  /* ── Model ready callback ───────────────────────────────────── */
  function onModelReady() {
   modelReady = true;
   hideOverlay();
   console.log('[draw.js] SketchRNN model ready:', currentModel);
  }

  /* ── AI generation ──────────────────────────────────────────── */
  const RDP_EPSILON    = 2.0;  // px; SketchRNN's training data uses ~2.0
  const MAX_AI_STEPS   = 140;  // cap per turn so the AI adds to the sketch
  const MAX_AI_STROKES = 4;   // ...rather than drawing a whole new one

  function addUserStroke(points) {
   const stroke = { owner: 'user', points };
   userStrokes.push(points);
   timeline.push(stroke);
  }

  function addAiStroke(points) {
   if (points.length < 2) return;
   aiStrokes.push(points);
   timeline.push({ owner: 'ai', points });
  }

  /**
   * Convert the drawing into SketchRNN's stroke format. Each step is the
   * offset from the previous point plus the pen state *after* that point:
   * 'down' while a stroke continues, 'up' on its last point.
   */
  function drawingToSeed() {
   const steps = [];
   let prev = null;
   for (const stroke of timeline) {
    const pts = rdpSimplify(stroke.points, RDP_EPSILON);
    pts.forEach((pt, i) => {
     if (prev) {
      steps.push({
       dx: pt.x - prev.x,
       dy: pt.y - prev.y,
       pen: i === pts.length - 1 ? 'up' : 'down',
      });
     }
     prev = pt;
    });
   }
   return { steps, lastPoint: prev };
  }

  function triggerAI() {
   if (!modelReady || !aiEnabled || isGenerating) return;

   const { steps, lastPoint } = drawingToSeed();
   if (!lastPoint || steps.length < 2) return;

   // The last step becomes the model's current pen input; the rest prime its
   // memory. This is how the SketchRNN demos continue a user's drawing.
   const seed = steps.slice(0, -1);
   const last = steps[steps.length - 1];

   try {
    sketchRNN.reset();
    if (Array.isArray(sketchRNN.penState)) {
     sketchRNN.penState = [last.dx, last.dy, 0, 1, 0]; // pen lifted after the last point
    }
   } catch (e) {
    console.warn('[draw.js] SketchRNN reset failed:', e);
    return;
   }

   isGenerating = true;
   const myGeneration = ++generationId;
   const state = {
    cursor: { x: lastPoint.x, y: lastPoint.y },
    penDown: false,   // the user's stroke just ended, so the pen starts lifted
    steps: 0,
    strokes: 0,
   };
   currentAiStroke = [];
   generateStep(myGeneration, state, seed);
  }

  function generateStep(myGeneration, state, seed) {
   if (myGeneration !== generationId || !isGenerating) return;

   const onResult = function (err, result) {
    if (myGeneration !== generationId) return; // user drew or cleared meanwhile
    if (err || !result) {
     console.warn('[draw.js] SketchRNN generate error:', err);
     finishGeneration();
     return;
    }

    const next = { x: state.cursor.x + (result.dx || 0), y: state.cursor.y + (result.dy || 0) };

    // The previous step's pen state decides whether this movement is drawn.
    if (state.penDown) {
     if (currentAiStroke.length === 0) currentAiStroke.push(state.cursor);
     drawAiSegment(state.cursor, next);
     currentAiStroke.push(next);
    }
    state.cursor = next;
    state.steps++;

    if (result.pen === 'up' || result.pen === 'end') {
     if (currentAiStroke.length > 1) state.strokes++;
     addAiStroke(currentAiStroke);
     currentAiStroke = [];
    }
    state.penDown = result.pen === 'down';

    const done = result.pen === 'end'
     || state.steps >= MAX_AI_STEPS
     || state.strokes >= MAX_AI_STROKES;
    if (done) {
     finishGeneration();
     return;
    }
    generateStep(myGeneration, state, null);
   };

   try {
    if (seed && seed.length) {
     sketchRNN.generate({ temperature }, seed, onResult);
    } else {
     sketchRNN.generate({ temperature }, onResult);
    }
   } catch (e) {
    console.warn('[draw.js] sketchRNN.generate threw:', e);
    finishGeneration();
   }
  }

  function finishGeneration() {
   addAiStroke(currentAiStroke);
   currentAiStroke = [];
   isGenerating = false;
  }

  function stopGeneration() {
   generationId++;
   finishGeneration();
  }

  /** Ramer–Douglas–Peucker simplification on plain {x, y} points. */
  function rdpSimplify(points, epsilon) {
   if (points.length < 3) return points.slice();
   const first = points[0];
   const last = points[points.length - 1];
   let maxDist = -1;
   let index = 0;
   for (let i = 1; i < points.length - 1; i++) {
    const d = distanceToSegment(points[i], first, last);
    if (d > maxDist) { maxDist = d; index = i; }
   }
   if (maxDist <= epsilon) return [first, last];
   const left = rdpSimplify(points.slice(0, index + 1), epsilon);
   const right = rdpSimplify(points.slice(index), epsilon);
   return left.slice(0, -1).concat(right);
  }

  function distanceToSegment(pt, a, b) {
   const vx = b.x - a.x;
   const vy = b.y - a.y;
   const lenSq = vx * vx + vy * vy;
   if (lenSq === 0) return Math.hypot(pt.x - a.x, pt.y - a.y);
   const t = Math.max(0, Math.min(1, ((pt.x - a.x) * vx + (pt.y - a.y) * vy) / lenSq));
   return Math.hypot(pt.x - (a.x + t * vx), pt.y - (a.y + t * vy));
  }

  function drawAiSegment(a, b) {
   // AI strokes draw in accent color to visually distinguish from user strokes
   p.stroke(clrAccent1);
   p.strokeWeight(brushSize * 0.85);
   p.noFill();
   p.line(a.x, a.y, b.x, b.y);
  }

  /* ── Canvas helpers ─────────────────────────────────────────── */
  function clearCanvas() {
   stopGeneration();
   userStrokes = [];
   aiStrokes  = [];
   timeline   = [];
   currentStroke = [];
   currentAiStroke = [];
   p.background(clrBg);
  }

  function undoLastStroke() {
   // Remove the most recent stroke, whoever drew it
   stopGeneration();
   const last = timeline.pop();
   if (last) {
    const list = last.owner === 'ai' ? aiStrokes : userStrokes;
    const i = list.lastIndexOf(last.points);
    if (i !== -1) list.splice(i, 1);
   }
   redrawAll();
  }

  function redrawAll() {
   p.background(clrBg);
   // Redraw user strokes
   p.strokeWeight(brushSize);
   p.noFill();
   for (const stroke of userStrokes) {
    p.stroke(getCurrentStrokeColor());
    p.beginShape();
    for (const pt of stroke) p.curveVertex(pt.x, pt.y);
    p.endShape();
   }
   // Redraw AI strokes
   p.stroke(clrAccent1);
   p.strokeWeight(brushSize * 0.85);
   for (const stroke of aiStrokes) {
    p.beginShape();
    for (const pt of stroke) p.curveVertex(pt.x, pt.y);
    p.endShape();
   }
  }

  function getCurrentStrokeColor() {
   if (strokeColorMode === 'dark')  return '#111111';
   if (strokeColorMode === 'accent') return clrAccent1;
   // 'auto': dark in light theme, light in dark theme
   const theme = document.documentElement.dataset.theme || 'dark';
   return theme === 'light' ? '#111111' : '#f0f0f0';
  }

  function isOutsideCanvas() {
   return p.mouseX < 0 || p.mouseX > p.width || p.mouseY < 0 || p.mouseY > p.height;
  }

  /* ── Model switching ────────────────────────────────────────── */
  function loadModel(modelName) {
   currentModel = modelName;
   modelReady  = false;
   isGenerating = false;
   showOverlay(`Loading "${modelName}" model…`);
   clearCanvas();
   try {
    sketchRNN = ml5.sketchRNN(currentModel, onModelReady);
   } catch (e) {
    console.error('[draw.js] model reload error:', e);
    showError(String(e));
   }
  }

  /* ── AI toggle ──────────────────────────────────────────────── */
  function toggleAI() {
   aiEnabled = !aiEnabled;
  }

  /* ── Theme ──────────────────────────────────────────────────── */
  function refreshTheme() {
   const cv = LabUtils.getCSSVar;
   clrBg     = cv('--clr-bg')       || '#0d0d0d';
   clrFg     = cv('--clr-fg')       || '#f0f0f0';
   clrAccent1  = cv('--clr-accent-1')    || '#c4b0f5';
   clrFgMuted  = cv('--clr-fg-muted')    || '#888888';
   clrAccentText = cv('--clr-accent-1-text') || '#4f28b8';
  }

  /* ── Panel ──────────────────────────────────────────────────── */
  function buildPanel() {
   const container = document.getElementById('sketch-container');
   const panel = LabUtils.createPanel(container, 'Controls');

   panel.addSlider('Brush size', 1, 8, brushSize, 1, (v) => {
    brushSize = v;
   });

   panel.addSelect('Stroke color', ['auto', 'dark', 'accent'], strokeColorMode, (v) => {
    strokeColorMode = v;
   });

   panel.addSlider('Temperature', 0.2, 1.0, temperature, 0.05, (v) => {
    temperature = v;
   });

   panel.addSelect('Model', ['cat', 'face', 'yoga'], currentModel, (v) => {
    loadModel(v);
   });

   panel.addSeparator();

   panel.addButtons([
    {
     label: aiEnabled ? 'AI Pause ⏸' : 'AI Play ',
     id: 'btn-ai-playpause',
     onClick: function (btn) {
      toggleAI();
      btn.textContent = aiEnabled ? 'AI Pause ⏸' : 'AI Play ';
     }
    },
    {
     label: 'Clear ↺',
     onClick: () => clearCanvas()
    }
   ]);

   panel.addButtons([
    {
     label: 'Undo ↩',
     onClick: () => undoLastStroke()
    },
    {
     label: 'Save PNG',
     onClick: () => LabUtils.exportPNG(document.querySelector('#sketch-container canvas'), 'ai-drawing')
    }
   ]);

   panel.addSeparator();

   panel.addButtons([
    {
     label: 'Fullscreen',
     onClick: () => LabUtils.initFullscreen(container)
    }
   ]);

   panel.addHint(
    'Draw with mouse/touch · AI adds to your sketch when you lift the pen\n' +
    'Space: AI on/off · R: clear · Ctrl+Z: undo · F: fullscreen · S: save'
   );
  }

  /* ── Help overlay ───────────────────────────────────────────── */
  function buildHelp() {
   const container = document.getElementById('sketch-container');
   LabUtils.createHelp(container, [
    '**AI Drawing — SketchRNN**',
    'Draw on the canvas. When you lift the pen, the AI reads your whole sketch and adds a few strokes to it, e.g. whiskers on a cat face. Pick the model that matches what you are drawing.',
    'Lavender strokes are AI-generated; white/dark strokes are yours.',
    '',
    '**Keys:** Space – AI on/off · R – clear · Ctrl+Z – undo · F – fullscreen · S – save PNG',
   ].join('\n'));
  }

 }, document.getElementById('sketch-container'));

}());
