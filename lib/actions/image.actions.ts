"use server";

import { revalidatePath } from "next/cache";
import { auth } from "@clerk/nextjs/server";
import { v2 as cloudinary } from "cloudinary";
import { connectToDatabase } from "../database/mongoose";
import { handleError } from "../utils";
import User from "../database/models/user.model";
import Image from "../database/models/image.model";

cloudinary.config({
  cloud_name: process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
});

const populateUser = (query: any) =>
  query.populate({
    path: "author",
    model: User,
    select: "_id firstName lastName clerkId",
  });

async function getCurrentUser() {
  const { userId: clerkId } = await auth();
  if (!clerkId) throw new Error("Unauthorized");

  await connectToDatabase();

  const user = await User.findOne({ clerkId });
  if (!user) throw new Error("User not found");

  return user;
}

// Only allow image URLs from OUR Cloudinary account (or no URL at all)
function isSafeOriginalUrl(url?: string) {
  if (!url) return true;
  const cloudName = process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME;
  return !!cloudName && url.startsWith(`https://res.cloudinary.com/${cloudName}/`);
}

type UpdateImageInput = {
  imageId: string;
  image: AddImageParams["image"];
};

export async function addImage({ image, userId }: AddImageParams) {
  try {
    const author = await getCurrentUser();

    if (author._id.toString() !== String(userId)) {
      throw new Error("Forbidden");
    }

    if (!isSafeOriginalUrl(image.originalImage?.imageUrl)) {
      throw new Error("Invalid image");
    }

    const cloudinaryImage = await cloudinary.uploader.upload(
      image.transformedImage.imageUrl
    );

    const newImage = await Image.create({
      ...image,
      transformedImage: {
        ...image.transformedImage,
        imageUrl: cloudinaryImage.secure_url,
      },
      author: author._id,
    });

    revalidatePath("/");

    return JSON.parse(JSON.stringify(newImage));
  } catch (error) {
    handleError(error);
  }
}

export async function updateImage({ imageId, image }: UpdateImageInput) {
  try {
    const user = await getCurrentUser();

    const existing = await Image.findById(imageId);
    if (!existing) throw new Error("No image found with the ID");

    // Ownership check: only the author can edit
    if (existing.author.toString() !== user._id.toString()) {
      throw new Error("Forbidden");
    }

    const title = image.title?.trim();
    if (!title || title.length > 100) throw new Error("Invalid title");

    if (!isSafeOriginalUrl(image.originalImage?.imageUrl)) {
      throw new Error("Invalid image");
    }

    // New AI result comes back as a base64 data URL -> upload it to Cloudinary.
    // Otherwise the only URL we accept is the one already saved.
    let transformedUrl = image.transformedImage.imageUrl;
    if (transformedUrl.startsWith("data:image/")) {
      const uploaded = await cloudinary.uploader.upload(transformedUrl);
      transformedUrl = uploaded.secure_url;
    } else if (transformedUrl !== existing.transformedImage.imageUrl) {
      throw new Error("Invalid image");
    }

    const updated = await Image.findByIdAndUpdate(
      imageId,
      {
        title,
        prompt: image.prompt,
        selectPrompt: image.selectPrompt,
        originalImage: image.originalImage,
        transformedImage: { ...image.transformedImage, imageUrl: transformedUrl },
      },
      { new: true }
    );

    revalidatePath("/");
    revalidatePath(`/image/${imageId}`);

    return JSON.parse(JSON.stringify(updated));
  } catch (error) {
    handleError(error);
  }
}

export async function getImageById(imageId: string) {
  try {
    await connectToDatabase();

    const image = await populateUser(Image.findById(imageId));
    if (!image) throw new Error("Image not found");

    return JSON.parse(JSON.stringify(image));
  } catch (error) {
    handleError(error);
  }
}

export async function getAllImages() {
  try {
    await connectToDatabase();

    const images = await Image.find({});

    return JSON.parse(JSON.stringify(images));
  } catch (error) {
    handleError(error);
  }
}

export async function getUserImages(userId: string) {
  try {
    const user = await getCurrentUser();

    if (user._id.toString() !== String(userId)) {
      throw new Error("Forbidden");
    }

    const images = await populateUser(Image.find({ author: user._id }));

    return JSON.parse(JSON.stringify(images));
  } catch (error) {
    handleError(error);
  }
}

export async function deleteImage(imageId: string) {
  try {
    const user = await getCurrentUser();

    const image = await Image.findById(imageId);
    if (!image) throw new Error("No image found with the ID");

    if (image.author.toString() !== user._id.toString()) {
      throw new Error("Forbidden");
    }

    const deletedImage = await Image.findByIdAndDelete(imageId);

    revalidatePath("/");

    return JSON.parse(JSON.stringify(deletedImage));
  } catch (error) {
    handleError(error);
  }
}