/**
 * Mobile Verification System - Firebase Integration
 * Handles organizer verification requests and document uploads
 */

import { db, storage, auth } from '../config/firebase';
import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  serverTimestamp,
} from 'firebase/firestore';
import {
  ref,
  uploadBytes,
  getDownloadURL,
} from 'firebase/storage';
import * as ImagePicker from 'expo-image-picker';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { backendJson } from './api/backend';

// Types
export type VerificationStatus =
  | 'not_started'
  | 'in_progress'
  | 'pending' // legacy (migrate to pending_review)
  | 'pending_review'
  | 'in_review'
  | 'approved'
  | 'changes_requested'
  | 'rejected';

export type StepStatus = 'incomplete' | 'complete' | 'needs_attention';

export interface VerificationStep {
  id: string;
  title: string;
  description: string;
  status: StepStatus;
  required: boolean;
  fields: Record<string, any>;
  missingFields?: string[];
  errorMessage?: string;
}

export interface VerificationFiles {
  governmentId?: {
    front?: string;
    back?: string;
    uploadedAt?: Date;
    /**
     * WHICH document this is. A passport is a single photo page — asking for a
     * "back" produces either a blank submission or a photo of nothing, and the
     * reviewer cannot tell those apart from a missing upload. Knowing the type
     * also tells the reviewer what they should be looking at: an MRZ on a
     * passport, a CIN number on a Haitian national ID.
     */
    documentType?: 'passport' | 'national_id' | 'drivers_license';
  };
  selfie?: {
    path?: string;
    uploadedAt?: Date;
  };
  /**
   * The liveness clip and the challenge it was recorded against.
   *
   * `sequence` is what makes the video evidence rather than decoration: it is
   * generated fresh per attempt, so a reviewer (or the analysis service) can
   * check the person performed THESE actions in THIS order. A clip that does not
   * match its own challenge is a replay, however convincing the face looks.
   */
  liveness?: {
    path?: string;
    uploadedAt?: Date;
    sequence?: { id: string; signal: string }[];
    secondsPerPrompt?: number;
    startedAt?: string;
    /**
     * Consent to biometric capture, recorded BEFORE the camera ran.
     *
     * Illinois' BIPA and Texas' CUBI attach to where the PERSON is, not to which
     * currency they are paid in — and much of this audience is diaspora holding a
     * Haitian payout profile while living in the US. Both require informed,
     * explicit consent before capture; an unrecorded consent is indistinguishable
     * from none. `version` pins which wording they actually saw.
     */
    consent?: {
      version: string;
      grantedAt: string;
    };
  };
}

export interface VerificationRequest {
  userId: string;
  status: VerificationStatus;
  steps: {
    organizerInfo: VerificationStep;
    governmentId: VerificationStep;
    selfie: VerificationStep;
    businessDetails: VerificationStep;
    payoutSetup: VerificationStep;
  };
  files: VerificationFiles;
  submittedAt?: string;
  reviewedAt?: string;
  reviewNotes?: string;
  reasonCodes?: string[];
  createdAt: string;
  updatedAt: string;
}

/**
 * Get verification request for user
 */
export async function getVerificationRequest(
  userId: string
): Promise<VerificationRequest | null> {
  try {
    const docRef = doc(db, 'verification_requests', userId);
    const docSnap = await getDoc(docRef);

    if (!docSnap.exists()) {
      return null;
    }

    const data = docSnap.data();

    return {
      ...data,
      createdAt: data.createdAt?.toDate?.()?.toISOString() || new Date().toISOString(),
      updatedAt: data.updatedAt?.toDate?.()?.toISOString() || new Date().toISOString(),
      submittedAt: data.submittedAt?.toDate?.()?.toISOString() || undefined,
      reviewedAt: data.reviewedAt?.toDate?.()?.toISOString() || undefined,
    } as VerificationRequest;
  } catch (error) {
    console.error('Error fetching verification request:', error);
    return null;
  }
}

/**
 * Initialize new verification request
 */
export async function initializeVerificationRequest(
  userId: string
): Promise<VerificationRequest> {
  const initialRequest: VerificationRequest = {
    userId,
    status: 'in_progress',
    steps: {
      organizerInfo: {
        id: 'organizerInfo',
        title: 'Organizer Information',
        description: 'Basic information about you and your organization',
        status: 'incomplete',
        required: true,
        fields: {},
        missingFields: ['full_name', 'phone', 'organization_name'],
      },
      governmentId: {
        id: 'governmentId',
        title: 'Government ID Upload',
        description: 'Upload a valid government-issued ID (front and back)',
        status: 'incomplete',
        required: true,
        fields: {},
        missingFields: ['id_front', 'id_back'],
      },
      selfie: {
        id: 'selfie',
        title: 'Identity Verification',
        description: 'Take a selfie holding your ID for verification',
        status: 'incomplete',
        required: true,
        fields: {},
      },
      businessDetails: {
        id: 'businessDetails',
        title: 'Business Details',
        description: 'Optional business registration and tax information',
        status: 'incomplete',
        required: false,
        fields: {},
      },
      payoutSetup: {
        id: 'payoutSetup',
        title: 'Payout Setup',
        description: 'Configure how you receive payments (can be set up later)',
        status: 'incomplete',
        required: false,
        fields: {},
      },
    },
    files: {},
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const docRef = doc(db, 'verification_requests', userId);
  await setDoc(docRef, {
    ...initialRequest,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  return initialRequest;
}

/**
 * Update verification step
 */
export async function updateVerificationStep(
  userId: string,
  stepId: keyof VerificationRequest['steps'],
  stepData: Partial<VerificationStep>
): Promise<void> {
  try {
    const docRef = doc(db, 'verification_requests', userId);
    const docSnap = await getDoc(docRef);

    if (!docSnap.exists()) {
      throw new Error('Verification request not found');
    }

    const currentData = docSnap.data() as VerificationRequest;
    const updatedSteps = {
      ...currentData.steps,
      [stepId]: {
        ...currentData.steps[stepId],
        ...stepData,
      },
    };

    await updateDoc(docRef, {
      steps: updatedSteps,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    console.error('Error updating verification step:', error);
    throw error;
  }
}

/**
 * Pick and upload image from camera or library
 */
export async function pickAndUploadImage(
  userId: string,
  documentType: 'id_front' | 'id_back' | 'selfie',
  useCamera: boolean = false,
  useFrontCamera: boolean = false
): Promise<string> {
  // Request permissions
  if (useCamera) {
    const { status } = await ImagePicker.requestCameraPermissionsAsync();
    if (status !== 'granted') {
      throw new Error('Camera permission is required');
    }
  } else {
    const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (status !== 'granted') {
      throw new Error('Photo library permission is required');
    }
  }

  // Which document this pick is for, so a photo taken while Android stopped
  // the app (camera open, memory tight) can be recovered on return
  // (recoverPendingImage).
  await AsyncStorage.setItem(PENDING_PICK_KEY, JSON.stringify({ userId, documentType, at: Date.now() })).catch(() => {});

  // Launch picker. No crop step: Android's cropper had unreadable dark menu
  // text, no Save button ("you have to press crop to submit") and could not
  // really edit (Tikra tester, 2026-12-03). An ID photo is reviewed as taken.
  const result = useCamera
    ? await ImagePicker.launchCameraAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsEditing: false,
        quality: 0.9,
        cameraType: useFrontCamera 
          ? ImagePicker.CameraType.front 
          : ImagePicker.CameraType.back,
      })
    : await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsEditing: false,
        quality: 0.9,
      });
  await AsyncStorage.removeItem(PENDING_PICK_KEY).catch(() => {});

  if (result.canceled) {
    throw new Error('Image selection cancelled');
  }

  // Upload to Firebase Storage
  const uri = result.assets[0].uri;
  return await uploadImageToStorage(userId, uri, documentType);
}

const PENDING_PICK_KEY = 'tikem:verification_pending_pick';

/**
 * A photo picked or taken while Android stopped the app: the camera app ran,
 * the system reclaimed the app's memory, and the person came back to a fresh
 * start (Tikra tester, 2026-12-03: "I keep getting taken back to the welcome
 * back page whenever I take a picture"). Matters most in Haiti (mostly Android). expo-image-picker keeps that result;
 * this uploads it for the document it was meant for. Null when there is none.
 */
export async function recoverPendingImage(
  userId: string
): Promise<{ documentType: 'id_front' | 'id_back' | 'selfie'; storagePath: string } | null> {
  let pending: { userId?: string; documentType?: string; at?: number } | null = null;
  try {
    pending = JSON.parse((await AsyncStorage.getItem(PENDING_PICK_KEY)) || 'null');
  } catch {
    pending = null;
  }
  if (!pending) return null;
  await AsyncStorage.removeItem(PENDING_PICK_KEY).catch(() => {});
  if (pending.userId !== userId || Date.now() - Number(pending.at || 0) > 30 * 60 * 1000) return null;
  const type = pending.documentType;
  if (type !== 'id_front' && type !== 'id_back' && type !== 'selfie') return null;
  let result: any = null;
  try {
    result = await ImagePicker.getPendingResultAsync();
  } catch {
    return null;
  }
  const uri = result && !result.canceled && Array.isArray(result.assets) ? result.assets[0]?.uri : null;
  if (!uri) return null;
  const storagePath = await uploadImageToStorage(userId, uri, type);
  return { documentType: type, storagePath };
}

/** Mirrors storage.rules for verification/{uid}/. */
const IMAGE_MAX_BYTES = 15 * 1024 * 1024;
const LIVENESS_MAX_BYTES = 40 * 1024 * 1024;
const IMAGE_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  heic: 'image/heic',
  heif: 'image/heif',
};

/** An allowed image type for this URI (camera/picker output is JPEG unless it says otherwise). */
export function imageTypeFromUri(uri: string): { extension: string; contentType: string } {
  const raw = (uri.split('?')[0].split('.').pop() || '').toLowerCase();
  const contentType = IMAGE_TYPES[raw];
  if (!contentType) return { extension: 'jpg', contentType: 'image/jpeg' };
  return { extension: raw === 'jpeg' ? 'jpg' : raw, contentType };
}

/**
 * Upload image blob to Firebase Storage
 */
async function uploadImageToStorage(
  userId: string,
  uri: string,
  documentType: string
): Promise<string> {
  try {
    // Check authentication
    const currentUser = auth.currentUser;
    if (!currentUser) {
      throw new Error('You must be logged in to upload documents');
    }
    
    if (currentUser.uid !== userId) {
      throw new Error('User ID mismatch');
    }

    console.log(`[Upload] Starting upload for ${documentType}`, {
      userId,
      authUserId: currentUser.uid,
      uri: uri.substring(0, 50) + '...',
    });

    // Fetch the image as blob
    const response = await fetch(uri);
    if (!response.ok) {
      throw new Error(`Failed to fetch image: ${response.statusText}`);
    }
    const blob = await response.blob();

    if (!blob || blob.size === 0) {
      throw new Error('Invalid image file');
    }
    if (blob.size >= IMAGE_MAX_BYTES) {
      throw new Error('This photo is too large. Please take it again');
    }

    // Always a NEW object name: storage.rules make KYC uploads create-only,
    // so a re-upload (e.g. while changes are requested) must not reuse a path.
    const { extension, contentType } = imageTypeFromUri(uri);
    const fileName = `${documentType}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${extension}`;
    const storagePath = `verification/${userId}/${fileName}`;
    const storageRef = ref(storage, storagePath);

    console.log(`[Upload] Uploading to: ${storagePath}, Size: ${blob.size} bytes`);

    // Upload with metadata
    const metadata = {
      contentType,
      customMetadata: {
        uploadedAt: new Date().toISOString(),
        documentType,
      },
    };

    await uploadBytes(storageRef, blob, metadata);
    console.log(`[Upload] Success: ${storagePath}`);

    // Return storage path
    return storagePath;
  } catch (error: any) {
    console.error('Error uploading image:', error);
    throw new Error(error?.message || 'Failed to upload image to storage');
  }
}

/**
 * Upload a liveness clip.
 *
 * Kept separate from the image path because the content type, size and
 * sensitivity differ: this is biometric video, so it carries its own retention
 * expectations. Storage rules and any deletion policy should key on the
 * `liveness_` prefix.
 */
export async function uploadLivenessVideo(userId: string, uri: string): Promise<string> {
  const currentUser = auth.currentUser;
  if (!currentUser) throw new Error('You must be logged in to upload documents');
  if (currentUser.uid !== userId) throw new Error('User ID mismatch');

  const response = await fetch(uri);
  if (!response.ok) throw new Error(`Failed to read recording: ${response.statusText}`);
  const blob = await response.blob();
  if (!blob || blob.size === 0) throw new Error('The recording was empty. Please try again');

  const isMov = (uri.split('.').pop()?.toLowerCase() || '') === 'mov';
  const extension = isMov ? 'mov' : 'mp4';
  // storage.rules: liveness_* only, video/mp4 or video/quicktime, under 40MB.
  if (blob.size >= LIVENESS_MAX_BYTES) throw new Error('The recording is too large. Please record it again');
  const storagePath = `verification/${userId}/liveness_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${extension}`;
  await uploadBytes(ref(storage, storagePath), blob, {
    contentType: isMov ? 'video/quicktime' : 'video/mp4',
    customMetadata: { uploadedAt: new Date().toISOString(), documentType: 'liveness' },
  });

  return storagePath;
}

/**
 * Upload an image we ALREADY have a URI for.
 *
 * `pickAndUploadImage` owns the picker as well as the upload, which is fine when
 * the picker is how the photo arrives. The document scanner returns a captured,
 * deskewed file instead, so it needs the upload half on its own.
 */
export async function uploadIdImageFromUri(
  userId: string,
  uri: string,
  documentType: 'id_front' | 'id_back' | 'selfie'
): Promise<string> {
  return await uploadImageToStorage(userId, uri, documentType);
}

/**
 * Update verification files in Firestore
 */
export async function updateVerificationFiles(
  userId: string,
  filesData: Partial<VerificationFiles>
): Promise<void> {
  try {
    const docRef = doc(db, 'verification_requests', userId);
    const docSnap = await getDoc(docRef);

    if (!docSnap.exists()) {
      console.warn('[Verification] Document does not exist, initializing...');
      await initializeVerificationRequest(userId);
    }

    const currentData = docSnap.exists() ? docSnap.data() as VerificationRequest : null;
    // Deep-merge one level (governmentId/selfie) so a partial write (e.g. front
    // only) never wipes the stored other side, and strip undefined values —
    // Firestore's updateDoc throws on any `undefined` field.
    const stripUndefined = (obj: Record<string, any>) =>
      Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));
    const currentFiles: Record<string, any> = currentData?.files || {};
    const updatedFiles: Record<string, any> = { ...currentFiles };
    for (const [key, value] of Object.entries(filesData)) {
      if (value === undefined) continue;
      updatedFiles[key] =
        value && typeof value === 'object' && !Array.isArray(value) && !(value instanceof Date)
          ? stripUndefined({ ...(currentFiles[key] || {}), ...value })
          : value;
    }

    console.log(`[Verification] Updating files for user: ${userId}`);
    await updateDoc(docRef, {
      files: updatedFiles,
      updatedAt: serverTimestamp(),
    });
    console.log('[Verification] Files updated successfully');
  } catch (error: any) {
    console.error('[Verification] Error updating files:', error);
    throw new Error(error?.message || 'Failed to update verification files');
  }
}

/**
 * Submit verification for review
 */
export async function submitVerificationForReview(userId: string): Promise<void> {
  try {
    // Submit through the SERVER endpoint (not a bare client updateDoc): the
    // request's status is server-owned. The server reviews the documents
    // STORED on the request (Storage paths under verification/{uid}/), so no
    // URLs are sent — a permanent download URL to an ID image must never be
    // stored. A passport is a single photo page: it needs no back.
    const snap = await getDoc(doc(db, 'verification_requests', userId));
    const files = (snap.exists() ? (snap.data() as any)?.files : null) || {};
    const isPassport = files?.governmentId?.documentType === 'passport';
    const hasFront = !!files?.governmentId?.front;
    const hasBack = !!files?.governmentId?.back;
    const hasSelfie = !!files?.selfie?.path;
    if (!hasFront || !hasSelfie || (!isPassport && !hasBack)) {
      throw new Error(
        isPassport
          ? 'Please upload your passport photo page and a selfie before submitting.'
          : 'Please upload the front and back of your ID and a selfie before submitting.'
      );
    }

    await backendJson('/api/organizer/submit-verification', {
      method: 'POST',
      body: JSON.stringify({ userId }),
    });
  } catch (error) {
    console.error('Error submitting verification:', error);
    throw error;
  }
}

/**
 * Calculate completion percentage
 */
export function calculateCompletionPercentage(request: VerificationRequest): number {
  const requiredSteps = Object.values(request.steps).filter((s) => s.required);
  const completedSteps = requiredSteps.filter((s) => s.status === 'complete');
  return Math.round((completedSteps.length / requiredSteps.length) * 100);
}

/**
 * Get download URL for document (for preview)
 */
export async function getDocumentDownloadURL(storagePath: string): Promise<string> {
  try {
    const storageRef = ref(storage, storagePath);
    return await getDownloadURL(storageRef);
  } catch (error) {
    console.error('Error getting document download URL:', error);
    throw error;
  }
}
