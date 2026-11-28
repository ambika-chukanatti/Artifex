"use server";

import { auth } from "@clerk/nextjs/server";
import { z } from "zod";
import User from "../database/models/user.model";
import { connectToDatabase } from "../database/mongoose";
import { calculateIncrements } from "../utils";
import { getCreditFee, urlPath } from "@/constants";

const STABILITY_API_KEY = process.env.STABILITY_API_KEY;

// Keep total under the page's maxDuration (60s) so the refund code can still run
const STABILITY_TIMEOUT_MS = 45_000;
const IMAGE_DOWNLOAD_TIMEOUT_MS = 10_000;

const GenerateSchema = z.object({
  type: z.string(),
  prompt: z.string().trim().max(500),
  selectPrompt: z.string().trim().max(100),
  originalImage: z.object({
    imageUrl: z.string(),
    width: z.number(),
    height: z.number(),
  }),
  aspectRatio: z.string().max(20),
});

type GenerateParams = z.infer<typeof GenerateSchema>;

type GenerateResult =
  | { ok: true; imageUrl: string; creditBalance: number }
  | {
      ok: false;
      error: string;
      code: "UNAUTHORIZED" | "INSUFFICIENT_CREDITS" | "FAILED";
      creditBalance?: number;
    };

// Only allow images that live in OUR Cloudinary account.
// Without this, a user could make our server fetch any URL they like.
function isAllowedImageUrl(url: string) {
  const cloudName = process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME;
  return !!cloudName && url.startsWith(`https://res.cloudinary.com/${cloudName}/`);
}

// Cloudinary converts on the fly when "f_png" is added to the URL.
async function fetchAsPng(imageUrl: string) {
  const pngUrl = imageUrl.includes("/upload/")
    ? imageUrl.replace("/upload/", "/upload/f_png/")
    : imageUrl;

  const res = await fetch(pngUrl, {
    signal: AbortSignal.timeout(IMAGE_DOWNLOAD_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`Could not load original image (${res.status})`);

  const buffer = await res.arrayBuffer();
  return new Blob([buffer], { type: "image/png" });
}

async function buildEditForm(type: string, p: GenerateParams) {
  const png = await fetchAsPng(p.originalImage.imageUrl);
  const formData = new FormData();
  formData.append("image", png, "image.png");

  if (type === "recolor") {
    formData.append("prompt", p.prompt);
    formData.append("select_prompt", p.selectPrompt);
  } else if (type === "replace") {
    formData.append("prompt", p.prompt);
    formData.append("search_prompt", p.selectPrompt);
  } else if (type === "inpaint") {
    formData.append("prompt", p.prompt);
  } else if (type === "outpaint") {
    const d = calculateIncrements({
      currentWidth: p.originalImage.width,
      currentHeight: p.originalImage.height, // was .width (bug)
      targetAspectRatio: p.aspectRatio,
    });
    formData.append("left", d.left.toString());
    formData.append("right", d.right.toString());
    formData.append("up", d.up.toString());
    formData.append("down", d.down.toString());
    formData.append("output_format", "png");
  } else if (type === "remove") {
    formData.append("search_prompt", p.selectPrompt);
  } else if (type === "backgroundRemove") {
    formData.append("output_format", "png");
  } else if (type === "backgroundReplace") {
    formData.append("prompt", p.prompt);
    formData.append("output_format", "png");
  }

  return formData;
}

export async function generateImage(params: unknown): Promise<GenerateResult> {
  const { userId: clerkId } = await auth();
  if (!clerkId) {
    return { ok: false, code: "UNAUTHORIZED", error: "Please sign in again." };
  }

  if (!STABILITY_API_KEY) {
    console.error("STABILITY_API_KEY is not set");
    return { ok: false, code: "FAILED", error: "Server is not configured." };
  }

  // 1. Validate input BEFORE charging anything
  const parsed = GenerateSchema.safeParse(params);
  if (!parsed.success) {
    return { ok: false, code: "FAILED", error: "Invalid input." };
  }
  const p = parsed.data;
  const { type } = p;

  if (!(type in urlPath)) {
    return { ok: false, code: "FAILED", error: "Unknown action type." };
  }

  if (type !== "create" && !isAllowedImageUrl(p.originalImage.imageUrl)) {
    return { ok: false, code: "FAILED", error: "Invalid image." };
  }

  const fee = getCreditFee(type);

  await connectToDatabase();

  // 2. Deduct first. The condition makes it atomic: it only succeeds
  //    if the user still has enough credits.
  const charged = await User.findOneAndUpdate(
    { clerkId, creditBalance: { $gte: fee } },
    { $inc: { creditBalance: -fee } },
    { new: true }
  );

  if (!charged) {
    const current = await User.findOne({ clerkId }).select("creditBalance");
    return {
      ok: false,
      code: "INSUFFICIENT_CREDITS",
      error: `This action costs ${fee} credits.`,
      creditBalance: current?.creditBalance,
    };
  }

  // 3. Call Stability AI
  let imageUrl: string | null = null;
  let errorMessage = "Generation failed. Please try again.";

  try {
    if (type === "create") {
      const res = await fetch(
        "https://api.stability.ai/v1/generation/stable-diffusion-xl-1024-v1-0/text-to-image",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            Authorization: `Bearer ${STABILITY_API_KEY}`,
          },
          body: JSON.stringify({
            text_prompts: [{ text: p.prompt }],
            width: 1024,
            height: 1024,
            style_preset: p.selectPrompt,
          }),
          signal: AbortSignal.timeout(STABILITY_TIMEOUT_MS),
        }
      );

      if (res.status === 200) {
        const data = await res.json();
        imageUrl = `data:image/png;base64,${data.artifacts[0].base64}`;
      } else {
        errorMessage = `Stability error ${res.status}`;
        console.error("Stability create failed:", res.status, await res.text());
      }
    } else {
      const body = await buildEditForm(type, p);
      const res = await fetch(
        `https://api.stability.ai/v2beta/stable-image/edit/${urlPath[type as keyof typeof urlPath]}`,
        {
          method: "POST",
          headers: {
            Accept: "application/json",
            Authorization: `Bearer ${STABILITY_API_KEY}`,
          },
          body,
          signal: AbortSignal.timeout(STABILITY_TIMEOUT_MS),
        }
      );

      if (res.status === 200) {
        const data = await res.json();
        imageUrl = `data:image/png;base64,${data.image}`;
      } else {
        errorMessage = `Stability error ${res.status}`;
        console.error("Stability edit failed:", res.status, await res.text());
      }
    }
  } catch (err) {
    console.error("Stability request threw:", err);
    if (err instanceof Error && err.name === "TimeoutError") {
      errorMessage = "The AI took too long to respond.";
    }
  }

  // 4. Success: return the image and the new balance
  if (imageUrl) {
    return { ok: true, imageUrl, creditBalance: charged.creditBalance };
  }

  // 5. Failure: refund the credits we took
  const refunded = await User.findOneAndUpdate(
    { clerkId },
    { $inc: { creditBalance: fee } },
    { new: true }
  );

  return {
    ok: false,
    code: "FAILED",
    error: `${errorMessage} Your credits were refunded.`,
    creditBalance: refunded?.creditBalance,
  };
}