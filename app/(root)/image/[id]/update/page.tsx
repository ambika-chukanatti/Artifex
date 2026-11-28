import { auth } from "@clerk/nextjs/server"
import { notFound, redirect } from "next/navigation"
import ImageActionForm from "@/components/shared/ImageActionFrom"
import { getUserById } from "@/lib/actions/user.actions"
import { getImageById } from "@/lib/actions/image.actions"

const ImageUpdatePage = async ({ params }: SearchParamProps) => {
  const { id } = await params
  const { userId } = await auth()

  if (!userId) redirect("/sign-in")

  let image
  try {
    image = await getImageById(id)
  } catch {
    notFound()
  }

  if (!image) notFound()

  // Only the author may edit. Everyone else goes back to the view page.
  if (image.author?.clerkId !== userId) redirect(`/image/${id}`)

  const user = await getUserById(userId)

  return (
    <section className="w-full lg:h-screen flex flex-row">
      <ImageActionForm
        action="Update"
        userId={user._id}
        type={image.transformationType as ImageActionTypeKey}
        data={image}
        creditBalance={user.creditBalance}
      />
    </section>
  )
}

export default ImageUpdatePage