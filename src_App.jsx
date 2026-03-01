import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Shield, Heart, Trophy, RefreshCcw, Play, Target, Star, Users, Castle } from 'lucide-react';
import * as THREE from 'three';

// --- Constants & Config ---
const PLAYER_SPEED = 0.06; 
const BASE_ENEMY_SPEED = 0.02; 
const ARROW_SPEED = 0.6;
const LOOK_SENSITIVITY = 0.0025;
const TOTAL_WAVES = 10;

const WALL_RADIUS = 35;
const WALL_ZONE_WIDTH = 3.0; 
const GATE_ANGLES = [0, (20 / 60) * Math.PI * 2, (40 / 60) * Math.PI * 2];
const GATE_WIDTH_RAD = 0.15; 

const GUMMY_COLORS = [0xff4d4d, 0x4dff4d, 0xffff4d, 0xff4dff, 0x4da6ff];

// --- HELPER: Dynamic Physics Rubble ---
const spawnRubble = (scene, x, y, z, scale, count, particlesArray, baseMat, forceMat = null) => {
    const fallbackMat = new THREE.MeshStandardMaterial({ color: 0x8b4513, roughness: 0.9 });
    const roofMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.4 });
    
    const boxGeo = new THREE.BoxGeometry(1, 1, 1);
    const dodGeo = new THREE.DodecahedronGeometry(0.5, 0);
    
    for (let i = 0; i < count; i++) {
        const size = (Math.random() * 0.8 + 0.2) * scale;
        const isFrosting = Math.random() > 0.7;
        const isBrick = Math.random() > 0.4; // Mix of bricks and crumbs
        
        // Force the material if we are explicitly shattering a roof
        const mat = forceMat ? forceMat : (isFrosting ? roofMat : (baseMat || fallbackMat));
        
        const piece = new THREE.Mesh(isBrick ? boxGeo : dodGeo, mat);
        piece.castShadow = true;
        piece.receiveShadow = true;

        if (isBrick) {
            // Make them look like broken graham cracker slabs/bricks
            piece.scale.set(size * (1 + Math.random()), size * 0.6, size * (0.8 + Math.random()));
        } else {
            piece.scale.set(size, size * (0.6 + Math.random() * 0.8), size);
        }
        
        piece.position.set(
            x + (Math.random() - 0.5) * 4 * scale, 
            y + Math.random() * 3 * scale, 
            z + (Math.random() - 0.5) * 4 * scale
        );
        piece.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, Math.random() * Math.PI);
        
        const velocity = new THREE.Vector3(
            (Math.random() - 0.5) * 1.2, // Slightly wider explosion burst
            Math.random() * 0.6 + 0.2, 
            (Math.random() - 0.5) * 1.2
        );
        const rotVel = new THREE.Vector3(
            (Math.random() - 0.5) * 0.4, 
            (Math.random() - 0.5) * 0.4, 
            (Math.random() - 0.5) * 0.4
        );

        scene.add(piece);
        particlesArray.push({ mesh: piece, velocity, rotVel, size: isBrick ? size * 0.6 : size });
    }
};

const App = () => {
  const [gameState, setGameState] = useState('START'); 
  const [score, setScore] = useState(0);
  const [health, setHealth] = useState(3);
  
  const [currentWave, setCurrentWave] = useState(1);
  const [enemiesRemaining, setEnemiesRemaining] = useState(0);
  const [waveTransition, setWaveTransition] = useState(false);
  const [gateMessage, setGateMessage] = useState("");

  const mountRef = useRef(null);
  const requestRef = useRef(); 

  const gameRef = useRef({
    scene: null,
    camera: null,
    renderer: null,
    player: null,
    enemies: [],
    arrows: [],
    houses: [], 
    townHall: null, 
    gateMeshes: [],
    rubbleParticles: [], 
    destroyedGates: [0], 
    keys: {},
    rotation: { yaw: 0, pitch: 0 },
    walkTime: 0,
    spawnedInWave: 0,
    totalToSpawn: 0,
    enemySpeed: BASE_ENEMY_SPEED,
    spawnChance: 0.02,
    initialized: false,
    lastShotTime: 0,
    velocityY: 0,
    isJumping: false,
    autoShoot: false,
    isMouseDown: false
  });

  const isAtDestroyedGate = (x, z, destroyedIndices) => {
    const angle = Math.atan2(z, x);
    const normAngle = angle < 0 ? angle + Math.PI * 2 : angle;
    return destroyedIndices.some(idx => {
        let diff = Math.abs(normAngle - GATE_ANGLES[idx]);
        if (diff > Math.PI) diff = Math.PI * 2 - diff;
        return diff < GATE_WIDTH_RAD;
    });
  };

  const enforceWallBoundary = (currentPos, nextPos, g) => {
      const nextR = Math.hypot(nextPos.x, nextPos.z);
      const currR = Math.hypot(currentPos.x, currentPos.z);
      const innerBoundary = WALL_RADIUS - 2.5;
      const outerBoundary = WALL_RADIUS + 2.5;

      if (nextR < outerBoundary && nextR > innerBoundary) {
          if (!isAtDestroyedGate(nextPos.x, nextPos.z, g.destroyedGates)) {
              if (currR >= outerBoundary) {
                  const ratio = outerBoundary / nextR;
                  return new THREE.Vector3(nextPos.x * ratio, nextPos.y, nextPos.z * ratio);
              } else if (currR <= innerBoundary) {
                  const ratio = innerBoundary / nextR;
                  return new THREE.Vector3(nextPos.x * ratio, nextPos.y, nextPos.z * ratio);
              } else {
                  const ratio = outerBoundary / nextR;
                  return new THREE.Vector3(nextPos.x * ratio, nextPos.y, nextPos.z * ratio);
              }
          }
      }
      return nextPos;
  };

  const createGummyModel = (color, isEnemy = false) => {
    const group = new THREE.Group();
    
    // NEW: Realistic, translucent gummy material using Physical properties!
    const material = new THREE.MeshPhysicalMaterial({ 
        color: color, 
        transmission: 0.6, // Glass/Gelatin-like translucency
        opacity: 1, 
        metalness: 0.1, 
        roughness: 0.15, 
        ior: 1.5, 
        thickness: 0.8, 
        clearcoat: 1.0, 
        clearcoatRoughness: 0.1
    });

    const body = new THREE.Mesh(new THREE.SphereGeometry(0.5, 12, 12), material);
    body.scale.set(0.9, 1.1, 0.7); body.position.y = 0.6; body.castShadow = true; body.receiveShadow = true; group.add(body);
    
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.4, 12, 12), material);
    head.position.y = 1.35; head.castShadow = true; head.receiveShadow = true; group.add(head);
    
    const lEar = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 8), material);
    lEar.position.set(-0.25, 1.65, 0); lEar.castShadow = true; group.add(lEar);
    const rEar = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 8), material);
    rEar.position.set(0.25, 1.65, 0); rEar.castShadow = true; group.add(rEar);

    const armGeo = new THREE.SphereGeometry(0.18, 12, 12);
    
    const lArm = new THREE.Mesh(armGeo, material);
    lArm.name = "leftArm";
    lArm.scale.set(1, 1.5, 1);
    lArm.position.set(-0.45, 0.8, 0.15); 
    lArm.rotation.z = -Math.PI / 6;      
    lArm.rotation.x = -Math.PI / 8;      
    lArm.castShadow = true;
    group.add(lArm);

    const rArm = new THREE.Mesh(armGeo, material);
    rArm.name = "rightArm";
    rArm.scale.set(1, 1.5, 1);
    rArm.position.set(0.45, 0.8, 0.15);  
    rArm.rotation.z = Math.PI / 6;       
    rArm.rotation.x = -Math.PI / 8;  
    rArm.castShadow = true;    
    group.add(rArm);

    const legGeo = new THREE.SphereGeometry(0.22, 12, 12);
    
    const lLeg = new THREE.Mesh(legGeo, material);
    lLeg.name = "leftLeg";
    lLeg.scale.set(1, 1.3, 1);
    lLeg.position.set(-0.25, 0.2, 0.15); 
    lLeg.rotation.x = -Math.PI / 6;  
    lLeg.castShadow = true;    
    group.add(lLeg);

    const rLeg = new THREE.Mesh(legGeo, material);
    rLeg.name = "rightLeg";
    rLeg.scale.set(1, 1.3, 1);
    rLeg.position.set(0.25, 0.2, 0.15);  
    rLeg.rotation.x = -Math.PI / 6;  
    rLeg.castShadow = true;    
    group.add(rLeg);

    if (isEnemy) {
      const smartie = new THREE.Mesh(
        new THREE.CylinderGeometry(0.15, 0.15, 0.08, 16), 
        new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 0.5 })
      );
      smartie.rotation.x = Math.PI / 2;
      smartie.position.set(0, 1.55, 0.25);
      smartie.name = "smartieForehead";
      smartie.castShadow = true;
      group.add(smartie);
      
      const eyeMat = new THREE.MeshBasicMaterial({ color: 0x000000 });
      const eyeGeo = new THREE.SphereGeometry(0.04, 8, 8);
      const lEye = new THREE.Mesh(eyeGeo, eyeMat); lEye.position.set(-0.15, 1.4, 0.35); group.add(lEye);
      const rEye = new THREE.Mesh(eyeGeo, eyeMat); rEye.position.set(0.15, 1.4, 0.35); group.add(rEye);
    }
    return group;
  };

  useEffect(() => {
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0a0f1d); // Darker night sky color
    scene.fog = new THREE.FogExp2(0x0a0f1d, 0.015); // Enhanced fog

    const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.05, 1000);
    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    
    // Realistic Rendering Upgrades
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.2;

    mountRef.current.appendChild(renderer.domElement);

    // --- NIGHT TIME LIGHTING ---
    scene.add(new THREE.AmbientLight(0x404060, 0.3)); // Reduced base ambient
    
    // NEW: Realistic hemisphere bounce lighting (Night sky bouncing down, dark ground bouncing up)
    const hemiLight = new THREE.HemisphereLight(0x1a2a40, 0x0a0500, 0.7); 
    scene.add(hemiLight);
    
    const moonLight = new THREE.DirectionalLight(0xaabbff, 1.2); // Pale blue moonlight
    moonLight.position.set(-60, 80, -60);
    moonLight.castShadow = true;
    
    // High-res shadow properties covering the whole map
    moonLight.shadow.mapSize.width = 2048;
    moonLight.shadow.mapSize.height = 2048;
    moonLight.shadow.camera.near = 0.5;
    moonLight.shadow.camera.far = 250;
    moonLight.shadow.camera.left = -60;
    moonLight.shadow.camera.right = 60;
    moonLight.shadow.camera.top = 60;
    moonLight.shadow.camera.bottom = -60;
    moonLight.shadow.bias = -0.0005;
    scene.add(moonLight);

    // --- LEMON DROP MOON ---
    const moonGeo = new THREE.SphereGeometry(8, 32, 32);
    const moonMat = new THREE.MeshStandardMaterial({ 
        color: 0xfff0aa, 
        emissive: 0xffe066, 
        emissiveIntensity: 0.8, 
        roughness: 0.2,
        fog: false 
    });
    const moon = new THREE.Mesh(moonGeo, moonMat);
    moon.position.set(-60, 80, -60);
    scene.add(moon);

    const haloGeo = new THREE.SphereGeometry(9.5, 32, 32);
    const haloMat = new THREE.MeshBasicMaterial({ 
        color: 0xffe066, 
        transparent: true, 
        opacity: 0.15, 
        side: THREE.BackSide,
        blending: THREE.AdditiveBlending,
        fog: false
    });
    const halo = new THREE.Mesh(haloGeo, haloMat);
    moon.add(halo);

    // --- CANDY STARS ---
    const starsGeo = new THREE.BufferGeometry();
    const starsCount = 1200;
    const posArray = new Float32Array(starsCount * 3);
    const colorArray = new Float32Array(starsCount * 3);
    
    const starColors = [
        new THREE.Color(0xffffff), 
        new THREE.Color(0xfffcdb), 
        new THREE.Color(0xffb6c1), 
        new THREE.Color(0xadd8e6)
    ];

    for(let i=0; i < starsCount * 3; i+=3) {
        const r = 100 + Math.random() * 100;
        const theta = 2 * Math.PI * Math.random();
        const phi = Math.acos(Math.random()); 
        
        posArray[i] = r * Math.sin(phi) * Math.cos(theta);
        posArray[i+1] = r * Math.cos(phi) + 10; 
        posArray[i+2] = r * Math.sin(phi) * Math.sin(theta);

        const c = starColors[Math.floor(Math.random() * starColors.length)];
        colorArray[i] = c.r;
        colorArray[i+1] = c.g;
        colorArray[i+2] = c.b;
    }
    starsGeo.setAttribute('position', new THREE.BufferAttribute(posArray, 3));
    starsGeo.setAttribute('color', new THREE.BufferAttribute(colorArray, 3));

    const starsMat = new THREE.PointsMaterial({
        size: 0.9,
        vertexColors: true,
        transparent: true,
        opacity: 0.9,
        sizeAttenuation: true,
        fog: false 
    });
    const starMesh = new THREE.Points(starsGeo, starsMat);
    scene.add(starMesh);

    // --- PROCEDURAL CANDY GRASS ---
    const grassCanvas = document.createElement('canvas');
    grassCanvas.width = 1024;
    grassCanvas.height = 1024;
    const grassCtx = grassCanvas.getContext('2d');

    grassCtx.fillStyle = '#ff9ff3';
    grassCtx.fillRect(0, 0, 1024, 1024);

    const grassColors = ['#f368e0', '#ff6b81', '#ff9ff3', '#00d2d3', '#48dbfb'];
    for (let i = 0; i < 250000; i++) {
        grassCtx.strokeStyle = grassColors[Math.floor(Math.random() * grassColors.length)];
        grassCtx.lineWidth = 1 + Math.random() * 2;
        grassCtx.beginPath();
        
        const startX = Math.random() * 1024;
        const startY = Math.random() * 1024;
        const height = 15 + Math.random() * 25;
        const sway = (Math.random() - 0.5) * 20; 
        
        grassCtx.moveTo(startX, startY);
        grassCtx.quadraticCurveTo(startX + sway / 2, startY - height / 2, startX + sway, startY - height);
        grassCtx.stroke();
    }

    for (let i = 0; i < 15000; i++) {
        grassCtx.fillStyle = 'rgba(255, 255, 255, 0.4)';
        grassCtx.beginPath();
        grassCtx.arc(Math.random() * 1024, Math.random() * 1024, Math.random() * 1.5, 0, Math.PI * 2);
        grassCtx.fill();
    }

    const sprinkleColors = ['#ff4d4d', '#4dff4d', '#ffff4d', '#ff4dff', '#4da6ff', '#ffffff'];
    for (let i = 0; i < 3000; i++) { 
        grassCtx.fillStyle = sprinkleColors[Math.floor(Math.random() * sprinkleColors.length)];
        grassCtx.save();
        grassCtx.translate(Math.random() * 1024, Math.random() * 1024);
        grassCtx.rotate(Math.random() * Math.PI);
        grassCtx.beginPath();
        grassCtx.roundRect(0, 0, 3 + Math.random() * 3, 8 + Math.random() * 6, 3);
        grassCtx.fill();
        grassCtx.restore();
    }

    const grassTexture = new THREE.CanvasTexture(grassCanvas);
    grassTexture.wrapS = THREE.RepeatWrapping;
    grassTexture.wrapT = THREE.RepeatWrapping;
    grassTexture.repeat.set(25, 25); 
    grassTexture.needsUpdate = true;

    const ground = new THREE.Mesh(
        new THREE.PlaneGeometry(250, 250), 
        new THREE.MeshStandardMaterial({ map: grassTexture, roughness: 1.0 })
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    scene.add(ground);

    const foliageGroup = new THREE.Group();
    const grassGeo = new THREE.ConeGeometry(0.1, 1.2, 4); 
    grassGeo.translate(0, 0.6, 0); 
    const grassMat = new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0.0, side: THREE.DoubleSide });
    
    const grassCount = 25000;
    const instancedGrass = new THREE.InstancedMesh(grassGeo, grassMat, grassCount);
    instancedGrass.castShadow = true;
    instancedGrass.receiveShadow = true;

    const candyGeo = new THREE.DodecahedronGeometry(0.12, 0); 
    candyGeo.translate(0, 0.1, 0);
    const candyMat = new THREE.MeshStandardMaterial({ roughness: 0.4, metalness: 0.1 });
    
    const candyCount = 1500;
    const instancedCandy = new THREE.InstancedMesh(candyGeo, candyMat, candyCount);
    instancedCandy.castShadow = true;
    instancedCandy.receiveShadow = true;
    
    const dummy = new THREE.Object3D();
    const color = new THREE.Color();
    
    const grassPalette = ['#f368e0', '#ff6b81', '#ff9ff3', '#00d2d3', '#48dbfb'];
    const candyPalette = ['#ff4d4d', '#4dff4d', '#ffff4d', '#ff4dff', '#4da6ff', '#ffffff'];

    let validGrass = 0;
    while (validGrass < grassCount) {
        const r = Math.pow(Math.random(), 0.6) * 90; 
        const theta = Math.random() * 2 * Math.PI;
        const x = r * Math.cos(theta);
        const z = r * Math.sin(theta);
        
        if (Math.abs(x) < 8 && Math.abs(z) < 8) continue;

        dummy.position.set(x, 0, z);
        dummy.rotation.set((Math.random() - 0.5) * 0.4, Math.random() * Math.PI, (Math.random() - 0.5) * 0.4);
        
        const scaleY = 0.4 + Math.random() * 0.8;
        const scaleXZ = 0.6 + Math.random() * 0.8;
        dummy.scale.set(scaleXZ, scaleY, scaleXZ);
        dummy.updateMatrix();
        
        instancedGrass.setMatrixAt(validGrass, dummy.matrix);
        color.set(grassPalette[Math.floor(Math.random() * grassPalette.length)]);
        instancedGrass.setColorAt(validGrass, color);
        validGrass++;
    }

    let validCandy = 0;
    while (validCandy < candyCount) {
        const r = Math.pow(Math.random(), 0.6) * 90; 
        const theta = Math.random() * 2 * Math.PI;
        const x = r * Math.cos(theta);
        const z = r * Math.sin(theta);
        
        if (Math.abs(x) < 8 && Math.abs(z) < 8) continue;

        dummy.position.set(x, 0, z);
        dummy.rotation.set(Math.random() * Math.PI, Math.random() * Math.PI, Math.random() * Math.PI);
        const scale = 0.5 + Math.random() * 1.5;
        dummy.scale.set(scale, scale, scale);
        dummy.updateMatrix();
        
        instancedCandy.setMatrixAt(validCandy, dummy.matrix);
        color.set(candyPalette[Math.floor(Math.random() * candyPalette.length)]);
        instancedCandy.setColorAt(validCandy, color);
        validCandy++;
    }
    
    instancedGrass.instanceMatrix.needsUpdate = true;
    instancedGrass.instanceColor.needsUpdate = true;
    instancedCandy.instanceMatrix.needsUpdate = true;
    instancedCandy.instanceColor.needsUpdate = true;
    
    foliageGroup.add(instancedGrass);
    foliageGroup.add(instancedCandy);
    scene.add(foliageGroup);

    // --- PROCEDURAL GINGERBREAD TEXTURE GENERATOR ---
    const gbCanvas = document.createElement('canvas');
    gbCanvas.width = 1024; 
    gbCanvas.height = 1024;
    const gbCtx = gbCanvas.getContext('2d');
    
    gbCtx.fillStyle = '#8b4513';
    gbCtx.fillRect(0, 0, 1024, 1024);
    
    for (let i = 0; i < 80000; i++) { 
        const x = Math.random() * 1024;
        const y = Math.random() * 1024;
        const r = Math.random() * 2.0 + 0.5; 
        const rand = Math.random();
        
        if (rand < 0.3) gbCtx.fillStyle = '#4a2007'; 
        else if (rand < 0.6) gbCtx.fillStyle = '#b56526'; 
        else gbCtx.fillStyle = '#6b320d'; 
        
        gbCtx.beginPath();
        gbCtx.arc(x, y, r, 0, Math.PI * 2);
        gbCtx.fill();
    }
    
    // NEW: Add pixel noise to make it look like baked, crumbly graham cracker
    const gbImgData = gbCtx.getImageData(0, 0, 1024, 1024);
    for(let i=0; i<gbImgData.data.length; i+=4) {
        const noise = (Math.random() - 0.5) * 35;
        gbImgData.data[i] = Math.max(0, Math.min(255, gbImgData.data[i] + noise));
        gbImgData.data[i+1] = Math.max(0, Math.min(255, gbImgData.data[i+1] + noise));
        gbImgData.data[i+2] = Math.max(0, Math.min(255, gbImgData.data[i+2] + noise));
    }
    gbCtx.putImageData(gbImgData, 0, 0);
    
    const gbTexture = new THREE.CanvasTexture(gbCanvas);
    gbTexture.wrapS = THREE.RepeatWrapping;
    gbTexture.wrapT = THREE.RepeatWrapping;
    gbTexture.repeat.set(2, 2); 
    gbTexture.needsUpdate = true;
    
    const sharedGbMat = new THREE.MeshStandardMaterial({ 
        map: gbTexture, 
        bumpMap: gbTexture, 
        bumpScale: 0.15,  
        roughness: 0.9 
    });

    // --- PROCEDURAL CANDY SHINGLE TEXTURE ---
    const shCanvas = document.createElement('canvas');
    shCanvas.width = 512; shCanvas.height = 512;
    const shCtx = shCanvas.getContext('2d');
    shCtx.fillStyle = '#ffb3c6'; // Strawberry frosting base
    shCtx.fillRect(0, 0, 512, 512);
    
    // Draw colorful overlapping candy wafers
    const shingleColors = ['#ff99bb', '#ffccd6', '#ffffff', '#ffb3e6', '#ffd9e6'];
    for(let r = 0; r <= 8; r++) {
        for(let c = 0; c <= 8; c++) {
            shCtx.fillStyle = shingleColors[Math.floor(Math.random() * shingleColors.length)];
            shCtx.beginPath();
            const x = (c * 64) + ((r%2===0) ? 32 : 0);
            const y = r * 64;
            shCtx.arc(x, y, 35, 0, Math.PI*2);
            shCtx.fill();
            
            shCtx.lineWidth = 3;
            shCtx.strokeStyle = 'rgba(0,0,0,0.15)';
            shCtx.stroke();
        }
    }
    const shingleTex = new THREE.CanvasTexture(shCanvas);
    shingleTex.wrapS = THREE.RepeatWrapping;
    shingleTex.wrapT = THREE.RepeatWrapping;
    shingleTex.repeat.set(3, 3); 
    shingleTex.needsUpdate = true;
    
    const shingleMat = new THREE.MeshStandardMaterial({ 
        map: shingleTex, 
        roughness: 0.4, 
        bumpMap: shingleTex, 
        bumpScale: 0.08 
    });

    const chocCanvas = document.createElement('canvas');
    chocCanvas.width = 512; chocCanvas.height = 512;
    const chocCtx = chocCanvas.getContext('2d');
    chocCtx.fillStyle = '#2d1406'; 
    chocCtx.fillRect(0, 0, 512, 512);
    for(let i=0; i<300; i++) {
        chocCtx.fillStyle = Math.random() > 0.5 ? '#3a1a08' : '#220f04';
        chocCtx.beginPath();
        chocCtx.ellipse(Math.random()*512, Math.random()*512, Math.random()*80+20, Math.random()*10+5, Math.random()*Math.PI, 0, 2*Math.PI);
        chocCtx.fill();
    }
    
    // NEW: Add micro-noise to chocolate for realistic cocoa grit
    const chocImgData = chocCtx.getImageData(0, 0, 512, 512);
    for(let i=0; i<chocImgData.data.length; i+=4) {
        const noise = (Math.random() - 0.5) * 15;
        chocImgData.data[i] = Math.max(0, Math.min(255, chocImgData.data[i] + noise));
        chocImgData.data[i+1] = Math.max(0, Math.min(255, chocImgData.data[i+1] + noise));
        chocImgData.data[i+2] = Math.max(0, Math.min(255, chocImgData.data[i+2] + noise));
    }
    chocCtx.putImageData(chocImgData, 0, 0);

    const chocTexture = new THREE.CanvasTexture(chocCanvas);
    chocTexture.needsUpdate = true;
    const doorMatGlobal = new THREE.MeshStandardMaterial({ map: chocTexture, bumpMap: chocTexture, bumpScale: 0.05, roughness: 0.6 });
    // NEW: Icing bands instead of metal
    const bandMatGlobal = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.2, clearcoat: 0.8, clearcoatRoughness: 0.2 }); 

    // --- LOLLIPOP TREES ---
    const treeCoords = [
        [15, 25], [-26, 22], [25, 15], [-25, 12], 
        [20, -20], [-26, -18], [-8, -28], [8, -28]
    ];
    treeCoords.forEach(c => {
        const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.2, 5), new THREE.MeshStandardMaterial({ color: 0xffffff }));
        stick.position.set(c[0], 2.5, c[1]);
        stick.castShadow = true; stick.receiveShadow = true;
        scene.add(stick);
        
        const popColor = GUMMY_COLORS[Math.floor(Math.random() * GUMMY_COLORS.length)];
        // NEW: Translucent lollipop heads
        const pop = new THREE.Mesh(
            new THREE.SphereGeometry(2, 16, 16), 
            new THREE.MeshPhysicalMaterial({ color: popColor, transmission: 0.6, opacity: 1, roughness: 0.2, thickness: 1.5, clearcoat: 1.0, ior: 1.5 })
        );
        pop.position.set(c[0], 5.5, c[1]);
        pop.castShadow = true; pop.receiveShadow = true;
        scene.add(pop);
    });

    const createHouse = (x, z, scale = 1) => {
      const g = new THREE.Group();
      const bodyMat = sharedGbMat; 
      
      const bodyGeo = new THREE.BoxGeometry(4 * scale, 3 * scale, 4 * scale);
      const body = new THREE.Mesh(bodyGeo, bodyMat);
      body.position.y = 0; 
      body.name = "body";
      body.castShadow = true; body.receiveShadow = true;
      g.add(body);
      
      const edgeMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.3 });
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(bodyGeo), edgeMat);
      edges.name = "edges";
      g.add(edges);

      const roofMat = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.2, clearcoat: 0.8, clearcoatRoughness: 0.2 });
      const baseTrimGeo = new THREE.BoxGeometry(4.2 * scale, 0.4 * scale, 4.2 * scale);
      const baseTrim = new THREE.Mesh(baseTrimGeo, roofMat);
      baseTrim.position.y = -1.3 * scale;
      baseTrim.castShadow = true; baseTrim.receiveShadow = true;
      baseTrim.name = "baseTrim";
      g.add(baseTrim);

      // --- DETAILED ROOF GROUP (Crumbles upon destruction) ---
      const roofGroup = new THREE.Group();
      roofGroup.name = "roofGroup";
      roofGroup.position.y = 3 * scale;

      // 1. Shingled main roof
      const roof = new THREE.Mesh(new THREE.ConeGeometry(3.8 * scale, 3 * scale, 4), shingleMat);
      roof.rotation.y = Math.PI/4;
      roof.castShadow = true; roof.receiveShadow = true;
      roofGroup.add(roof); 

      // 2. Candy Cane Antenna
      const candyCane = new THREE.Group();
      candyCane.name = "candyCane";
      const ccMatWhite = new THREE.MeshStandardMaterial({ color: 0xffffff });
      const ccMatRed = new THREE.MeshStandardMaterial({ color: 0xff0000 });
      for(let i=0; i<4; i++) {
          const stripe = new THREE.Mesh(new THREE.CylinderGeometry(0.08 * scale, 0.08 * scale, 0.3 * scale, 8), i%2===0 ? ccMatWhite : ccMatRed);
          stripe.position.y = 1.5 * scale + (i * 0.3 * scale);
          stripe.castShadow = true;
          candyCane.add(stripe);
      }
      const ccHook = new THREE.Mesh(new THREE.TorusGeometry(0.2 * scale, 0.08 * scale, 8, 16, Math.PI), ccMatWhite);
      ccHook.position.set(0.2 * scale, 1.5 * scale + 1.2 * scale, 0);
      ccHook.rotation.y = Math.PI / 4;
      ccHook.castShadow = true;
      candyCane.add(ccHook);
      candyCane.position.set(-0.5 * scale, 0, 0.5 * scale);
      candyCane.rotation.z = -0.2;
      candyCane.rotation.x = 0.2;
      roofGroup.add(candyCane);

      // 3. Cute Chocolate Chimney
      const chimGroup = new THREE.Group();
      chimGroup.name = "chimneyGroup";
      chimGroup.position.set(1.2 * scale, 0.8 * scale, -1.2 * scale);
      
      const chimMat = new THREE.MeshStandardMaterial({ color: 0x3e1f0f, roughness: 0.9 });
      const chimGeo = new THREE.BoxGeometry(0.8 * scale, 1.8 * scale, 0.8 * scale);
      const chim = new THREE.Mesh(chimGeo, chimMat);
      chim.castShadow = true; chim.receiveShadow = true;
      chimGroup.add(chim);
      
      const chimTrimMat = new THREE.MeshStandardMaterial({ color: 0x221108, roughness: 0.9 });
      const chimTrim = new THREE.Mesh(new THREE.BoxGeometry(1.0 * scale, 0.2 * scale, 1.0 * scale), chimTrimMat);
      chimTrim.position.y = 0.9 * scale;
      chimTrim.castShadow = true;
      chimGroup.add(chimTrim);
      
      roofGroup.add(chimGroup);

      // 4. Colorful Gumdrops along the roof corners
      const cornerDrops = new THREE.Group();
      cornerDrops.name = "cornerDrops";
      const cDropGeo = new THREE.DodecahedronGeometry(0.2 * scale, 0);
      for(let r=0; r<4; r++) {
          const angle = (r * Math.PI) / 2 + Math.PI/4;
          for(let d=1; d<=4; d++) {
              const dropMat = new THREE.MeshPhysicalMaterial({ color: GUMMY_COLORS[Math.floor(Math.random() * GUMMY_COLORS.length)], transmission: 0.6, roughness: 0.2, clearcoat: 1.0 });
              const cDrop = new THREE.Mesh(cDropGeo, dropMat);
              // Calculate position climbing up the corner of the cone
              const yPos = -1.5 * scale + (d * 0.6 * scale);
              const radiusAtY = 3.8 * scale * (1 - (d * 0.6) / 3.0);
              cDrop.position.set(Math.cos(angle) * radiusAtY, yPos, Math.sin(angle) * radiusAtY);
              cDrop.castShadow = true; cDrop.receiveShadow = true;
              cornerDrops.add(cDrop);
          }
      }
      roofGroup.add(cornerDrops);
      
      g.add(roofGroup);

      // NEW: Unified detailed door group
      const doorGroup = new THREE.Group();
      doorGroup.name = "door";
      doorGroup.position.set(0, -0.5 * scale, 2.0 * scale);

      const doorMat = new THREE.MeshStandardMaterial({ color: 0x3e2723 });
      const doorMesh = new THREE.Mesh(new THREE.BoxGeometry(1.2 * scale, 2.0 * scale, 0.1 * scale), doorMat);
      doorMesh.position.set(0, 0, 0.05 * scale);
      doorMesh.castShadow = true; doorMesh.receiveShadow = true;
      doorGroup.add(doorMesh);
      
      const doorFrame = new THREE.Mesh(new THREE.BoxGeometry(1.5 * scale, 2.2 * scale, 0.15 * scale), roofMat);
      doorFrame.position.set(0, 0.1 * scale, 0);
      doorFrame.castShadow = true;
      doorGroup.add(doorFrame);

      const doorknob = new THREE.Mesh(new THREE.SphereGeometry(0.1 * scale, 8, 8), new THREE.MeshStandardMaterial({color: 0xffd700, metalness: 0.8, roughness: 0.2}));
      doorknob.position.set(0.4 * scale, 0, 0.15 * scale);
      doorGroup.add(doorknob);
      
      g.add(doorGroup);

      // NEW: Glowing Paneled Windows
      const winGeo = new THREE.PlaneGeometry(1 * scale, 1.2 * scale);
      const winMat = new THREE.MeshStandardMaterial({ color: 0xffff00, emissive: 0xffaa00, emissiveIntensity: 0.6, side: THREE.DoubleSide });
      const frameMat = new THREE.MeshStandardMaterial({ color: 0x3e2723 });
      
      const addRealWindow = (wx, wy, wz, rotY, name) => {
          const wGrp = new THREE.Group();
          wGrp.position.set(wx, wy, wz);
          wGrp.rotation.y = rotY;
          wGrp.name = name;
          
          const pane = new THREE.Mesh(winGeo, winMat);
          wGrp.add(pane);
          
          const vBar = new THREE.Mesh(new THREE.BoxGeometry(0.1 * scale, 1.2 * scale, 0.1 * scale), frameMat);
          vBar.position.z = 0.05; wGrp.add(vBar);
          const hBar = new THREE.Mesh(new THREE.BoxGeometry(1 * scale, 0.1 * scale, 0.1 * scale), frameMat);
          hBar.position.z = 0.05; wGrp.add(hBar);
          
          const sill = new THREE.Mesh(new THREE.BoxGeometry(1.2 * scale, 1.4 * scale, 0.15 * scale), roofMat);
          sill.position.z = -0.05;
          wGrp.add(sill);
          
          const awning = new THREE.Mesh(new THREE.BoxGeometry(1.4 * scale, 0.2 * scale, 0.3 * scale), roofMat);
          awning.position.set(0, 0.7 * scale, 0.1 * scale);
          wGrp.add(awning);

          g.add(wGrp);
      };

      addRealWindow(2.05 * scale, 0, 0, Math.PI / 2, "window1");
      addRealWindow(-2.05 * scale, 0, 0, -Math.PI / 2, "window2");
      addRealWindow(0, 0, -2.05 * scale, Math.PI, "window3");

      const gumdropColor = GUMMY_COLORS[Math.floor(Math.random() * GUMMY_COLORS.length)];
      // NEW: Translucent gumdrops
      const gumdropMat = new THREE.MeshPhysicalMaterial({ color: gumdropColor, transmission: 0.6, opacity: 1, roughness: 0.2, thickness: 0.5, clearcoat: 1.0, ior: 1.5 });
      const gumdrop = new THREE.Mesh(new THREE.SphereGeometry(0.6 * scale, 8, 8), gumdropMat);
      gumdrop.position.y = 4.6 * scale;
      gumdrop.name = "gumdrop";
      gumdrop.castShadow = true; gumdrop.receiveShadow = true;
      g.add(gumdrop);

      g.position.set(x, (3 * scale)/2, z);
      return g;
    };

    // --- GRAND GINGERBREAD TOWN HALL ---
    const thGroup = new THREE.Group();
    const thBodyMat = sharedGbMat; 
    // NEW: Glossy realistic frosting for the Town Hall
    const thRoofMat = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.2, clearcoat: 0.8, clearcoatRoughness: 0.2 });
    const thEdgeMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.3 });
    
    const buildWall = (w, h, d, x, y, z, name, customMat = null) => {
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), customMat || thBodyMat);
        mesh.position.set(x, y, z); mesh.name = name; 
        mesh.castShadow = true; mesh.receiveShadow = true;
        thGroup.add(mesh);
        const edges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(w, h, d)), thEdgeMat);
        edges.position.set(x, y, z); edges.name = name + "_edges"; thGroup.add(edges);
    };

    const baseRim = new THREE.Mesh(new THREE.BoxGeometry(10.4, 0.4, 10.4), thRoofMat);
    baseRim.position.set(0, 0.2, 0);
    baseRim.castShadow = true; baseRim.receiveShadow = true;
    thGroup.add(baseRim);

    buildWall(1, 6, 10, -4.5, 3, 0, "wallLeft");     
    buildWall(1, 6, 10,  4.5, 3, 0, "wallRight");    
    buildWall(8, 6, 1,   0, 3, -4.5, "wallBack");    
    buildWall(2.5, 6, 1, -3.25, 3, 4.5, "wallFrontL"); 
    buildWall(2.5, 6, 1,  3.25, 3, 4.5, "wallFrontR"); 

    // --- PROCEDURAL GRAHAM & CHOCOLATE TILE FLOOR ---
    const floorCanvas = document.createElement('canvas');
    floorCanvas.width = 1024; floorCanvas.height = 1024;
    const fCtx = floorCanvas.getContext('2d');
    
    fCtx.fillStyle = '#f3e5d8'; // Vanilla frosting grout
    fCtx.fillRect(0, 0, 1024, 1024);

    const tiles = 8;
    const tSize = 1024 / tiles;
    for(let x = 0; x < tiles; x++) {
        for(let y = 0; y < tiles; y++) {
            const isGraham = (x + y) % 2 === 0;
            fCtx.fillStyle = isGraham ? '#d4a373' : '#4a2511'; // Graham or Dark Chocolate
            fCtx.fillRect(x*tSize + 8, y*tSize + 8, tSize - 16, tSize - 16);
            
            // Soft bevel highlights
            fCtx.fillStyle = isGraham ? '#e6b98e' : '#5c3018';
            fCtx.fillRect(x*tSize + 8, y*tSize + 8, tSize - 16, 8);
            fCtx.fillRect(x*tSize + 8, y*tSize + 8, 8, tSize - 16);

            // Soft bevel shadows
            fCtx.fillStyle = isGraham ? '#bd8c5e' : '#2b1408';
            fCtx.fillRect(x*tSize + 8, y*tSize + tSize - 16, tSize - 16, 8);
            fCtx.fillRect(x*tSize + tSize - 16, y*tSize + 8, 8, tSize - 16);

            // Cracker dots for texture
            fCtx.fillStyle = isGraham ? '#a37449' : '#331709';
            for(let dx = 0.25; dx <= 0.75; dx += 0.5) {
                for(let dy = 0.25; dy <= 0.75; dy += 0.5) {
                    fCtx.beginPath();
                    fCtx.arc(x*tSize + tSize*dx, y*tSize + tSize*dy, 8, 0, Math.PI * 2);
                    fCtx.fill();
                }
            }
        }
    }
    
    const floorTex = new THREE.CanvasTexture(floorCanvas);
    floorTex.wrapS = floorTex.wrapT = THREE.RepeatWrapping;
    floorTex.repeat.set(3, 3); 
    floorTex.needsUpdate = true; // FORCE UPDATE
    
    const floorMat = new THREE.MeshStandardMaterial({ 
        map: floorTex, 
        bumpMap: floorTex,
        bumpScale: 0.08,
        roughness: 0.15, 
        metalness: 0.1 
    });

    // MAKE THE FLOOR A THICK 3D BOX SO IT CAN'T GLITCH UNDER THE GROUND
    const thFloor = new THREE.Mesh(new THREE.BoxGeometry(9.5, 0.2, 9.5), floorMat);
    thFloor.position.set(0, 0.1, 0); // Raised to sit cleanly above the dirt
    thFloor.receiveShadow = true;
    thGroup.add(thFloor);

    // --- ROYAL RED RUG ---
    const rugCanvas = document.createElement('canvas');
    rugCanvas.width = 256; rugCanvas.height = 512;
    const rCtx = rugCanvas.getContext('2d');
    
    rCtx.fillStyle = '#8b0000';
    rCtx.fillRect(0, 0, 256, 512);
    rCtx.strokeStyle = '#d4af37';
    rCtx.lineWidth = 16;
    rCtx.strokeRect(16, 16, 224, 480);
    rCtx.lineWidth = 4;
    rCtx.strokeRect(36, 36, 184, 440);
    rCtx.fillStyle = '#a01010'; 
    for(let i=0; i<5; i++) {
        const cy = 88 + i * 84;
        rCtx.beginPath();
        rCtx.moveTo(128, cy - 30);
        rCtx.lineTo(168, cy);
        rCtx.lineTo(128, cy + 30);
        rCtx.lineTo(88, cy);
        rCtx.fill();
    }

    const rugTex = new THREE.CanvasTexture(rugCanvas);
    rugTex.needsUpdate = true; // FORCE UPDATE
    const rugMat = new THREE.MeshStandardMaterial({ 
        map: rugTex, 
        roughness: 0.9, 
        bumpMap: rugTex,
        bumpScale: 0.05
    });

    // Make the rug thicker as well to sit on top of the new 3D floor
    const rugGeo = new THREE.BoxGeometry(3.2, 0.04, 6.0);
    const rug = new THREE.Mesh(rugGeo, rugMat);
    rug.position.set(-0.5, 0.22, 0.5); 
    rug.receiveShadow = true;
    thGroup.add(rug);

    // --- GRAND L-SHAPED CHOCOLATE STAIRCASE ---
    const stairsGroup = new THREE.Group();
    stairsGroup.name = "stairs";
    
    for (let i = 0; i < 7; i++) {
        const step = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.4, 0.6), doorMatGlobal);
        const pZ = 1.0 - (i * 0.5);   
        const pY = i * 0.4 + 0.2;     
        step.position.set(3.0, pY, pZ); 
        step.castShadow = true; step.receiveShadow = true;
        stairsGroup.add(step);
    }
    
    const landing = new THREE.Mesh(new THREE.BoxGeometry(2.0, 0.4, 2.0), doorMatGlobal);
    landing.position.set(3.0, 3.0, -3.2); 
    landing.castShadow = true; landing.receiveShadow = true;
    stairsGroup.add(landing);

    for (let i = 0; i < 8; i++) {
        const step = new THREE.Mesh(new THREE.BoxGeometry(0.6, 0.4, 2.0), doorMatGlobal);
        const pX = 1.7 - (i * 0.5);   
        const pY = 3.4 + (i * 0.4);   
        step.position.set(pX, pY, -3.2); 
        step.castShadow = true; step.receiveShadow = true;
        stairsGroup.add(step);
    }
    thGroup.add(stairsGroup);

    // --- GLOWING CANDY CHANDELIER ---
    const chandy = new THREE.Group();
    chandy.name = "chandelier";
    
    const coreMat = new THREE.MeshStandardMaterial({ color: 0xffe600, emissive: 0xffcc00, emissiveIntensity: 0.8 });
    const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.5, 0), coreMat);
    core.position.y = 4.0; 
    chandy.add(core);

    const ringMat = new THREE.MeshStandardMaterial({ color: 0x3e2723, roughness: 0.9 });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.8, 0.1, 8, 16), ringMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 4.0;
    ring.castShadow = true;
    chandy.add(ring);

    const dropColors = [0xff4d4d, 0x4dff4d, 0x4da6ff, 0xff4dff];
    const dropGeo = new THREE.ConeGeometry(0.15, 0.4, 4);
    dropGeo.translate(0, -0.2, 0);
    for(let i = 0; i < 4; i++) {
        const angle = (i / 4) * Math.PI * 2;
        const dropMat = new THREE.MeshStandardMaterial({ color: dropColors[i], emissive: dropColors[i], emissiveIntensity: 0.4 });
        const drop = new THREE.Mesh(dropGeo, dropMat);
        drop.position.set(Math.cos(angle) * 0.8, 4.0, Math.sin(angle) * 0.8);
        chandy.add(drop);
    }

    const rope = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 2.0), new THREE.MeshStandardMaterial({ color: 0xffffff }));
    rope.position.y = 5.0; 
    chandy.add(rope);

    // Boosted brightness significantly so the floor pops out
    const chandyLight = new THREE.PointLight(0xffeaa0, 8.0, 25); 
    chandyLight.position.y = 3.5;
    chandy.add(chandyLight);

    chandy.position.set(-1.0, 0, 0); 
    thGroup.add(chandy);

    // --- NICE CANDY PLANNING TABLE ---
    const tableGroup = new THREE.Group();
    
    const tableCanvas = document.createElement('canvas');
    tableCanvas.width = 256; tableCanvas.height = 256;
    const tCtx = tableCanvas.getContext('2d');
    tCtx.fillStyle = '#4a2511'; 
    tCtx.fillRect(0,0,256,256);
    tCtx.fillStyle = '#6b361a'; 
    for(let i=0; i<50; i++) {
        tCtx.beginPath();
        tCtx.ellipse(Math.random()*256, Math.random()*256, Math.random()*40+10, Math.random()*5+2, Math.random()*Math.PI, 0, 2*Math.PI);
        tCtx.fill();
    }
    const tableTex = new THREE.CanvasTexture(tableCanvas);
    tableTex.needsUpdate = true; // FORCE UPDATE
    const tableMat = new THREE.MeshStandardMaterial({ map: tableTex, roughness: 0.2 });

    const tableTop = new THREE.Mesh(new THREE.BoxGeometry(1.6, 0.15, 2.6), tableMat);
    tableTop.position.set(-3.2, 1.0, 0);
    tableTop.castShadow = true; tableTop.receiveShadow = true;
    tableGroup.add(tableTop);

    const tableTrim = new THREE.Mesh(new THREE.BoxGeometry(1.7, 0.05, 2.7), new THREE.MeshStandardMaterial({ color: 0xffd700, roughness: 0.3, metalness: 0.5 }));
    tableTrim.position.set(-3.2, 