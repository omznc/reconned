import { Button } from "@components/ui/button";
import { zodResolver } from "@hookform/resolvers/zod";
import { createFileRoute } from "@tanstack/react-router";
import type { SuccessContext } from "better-auth/react";
import { Key, MailIcon } from "lucide-react";
import { useExtracted } from "next-intl";
import { useQueryState } from "nuqs";
import posthog from "posthog-js";
import { Suspense, useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import * as z from "zod";
import { AuthFormSkeleton } from "@/components/auth/auth-form-skeleton";
import { GoogleLoginButton } from "@/components/auth/google-login-button";
import { TurnstileWidget, type TurnstileWidgetRef } from "@/components/auth/turnstile-widget";
import { Loader } from "@/components/loader";
import { LoaderSubmitButton } from "@/components/loader-submit-button";
import { CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Form, FormControl, FormField, FormItem, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Link, useRouter } from "@/i18n/navigation";
import { authClient } from "@/lib/auth-client";
import { env } from "@/lib/env";
import { sanitizeRedirectTo } from "@/lib/safe-redirect";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/{-$locale}/_auth/login")({
	component: LoginPage,
});

function LoginPage() {
	return (
		<Suspense fallback={<AuthFormSkeleton />}>
			<LoginPageContent />
		</Suspense>
	);
}

function LoginPageContent() {
	const [isLoading, setIsLoading] = useState(false);
	const [isPasskeyLoading, setIsPasskeyLoading] = useState(false);
	const [isForgotPasswordLoading, setIsForgotPasswordLoading] = useState(false);
	const [isError, setIsError] = useState(false);
	const router = useRouter();
	const t = useExtracted();
	const turnstileRef = useRef<TurnstileWidgetRef>(null);
	const [email, setEmail] = useQueryState("email", {
		defaultValue: "",
		clearOnDefault: true,
		shallow: true,
	});
	const [rawRedirectTo] = useQueryState("redirectTo");
	const redirectTo = sanitizeRedirectTo(rawRedirectTo) ?? null;
	const [message, setMessage] = useQueryState("message");
	const [mcp] = useQueryState("mcp");
	const [lastMethod, setLastMethod] = useState<string | null>(null);
	const [hasPendingMcp, setHasPendingMcp] = useState(false);

	useEffect(() => {
		if (mcp === "1") {
			const params = sessionStorage.getItem("mcp_oauth_params");
			if (params) {
				sessionStorage.removeItem("mcp_oauth_params");
				// Full browser navigation — the Next client router would fetch this
				// redirecting API route as RSC and then hard-navigate on failure,
				// running the authorize endpoint twice and hitting Claude's OAuth
				// callback twice with the same state (invalid_grant).
				window.location.replace(`/api/auth/mcp/authorize${params}`);
			}
			return;
		}
		setLastMethod(authClient.getLastUsedLoginMethod());
		const isMcpOAuth = !!new URLSearchParams(window.location.search).get("response_type");
		if (isMcpOAuth) {
			sessionStorage.setItem("mcp_oauth_params", window.location.search);
			setHasPendingMcp(true);
		} else if (sessionStorage.getItem("mcp_oauth_params")) {
			sessionStorage.removeItem("mcp_oauth_params");
		}
	}, [mcp]);

	const loginSchema = z.object({
		email: z.string().email(t("Invalid email")),
		password: z.string().min(1, t("Your password is required")),
		turnstileToken: z.string().min(1, t("Captcha error")),
	});

	type LoginFormValues = z.infer<typeof loginSchema>;

	// Initialize react-hook-form
	const form = useForm<LoginFormValues>({
		resolver: zodResolver(loginSchema),
		defaultValues: {
			email: email || "",
			password: "",
			turnstileToken: "",
		},
		mode: "onChange",
	});

	useEffect(() => {
		if (message) {
			toast.info(decodeURIComponent(message));
			setMessage(null, { shallow: true });
		}
	}, [message, setMessage]);

	function handleSuccessfulLogin(
		// biome-ignore lint/suspicious/noExplicitAny: It's not typed.
		context: SuccessContext<any>,
	): void | Promise<void> {
		if (context.data.twoFactorRedirect) {
			router.push("/two-factor");
			return;
		}
		const mcpParams = sessionStorage.getItem("mcp_oauth_params");
		if (mcpParams) {
			sessionStorage.removeItem("mcp_oauth_params");
			// Full browser navigation, not router.replace — see the mcp=1 effect above.
			window.location.replace(`/api/auth/mcp/authorize${mcpParams}`);
			return;
		}
		router.push(redirectTo || "/");
		router.refresh();
	}

	async function onSubmit(data: LoginFormValues) {
		const headers = new Headers();
		headers.append("x-captcha-response", data.turnstileToken);

		// Never include the email — this fires on failed logins too, which would export typo'd and
		// non-user addresses to a third party.
		posthog.capture("user_login_attempt", {
			method: "email",
		});

		await authClient.signIn.email({
			email: data.email,
			password: data.password,
			fetchOptions: {
				headers: headers,
				onRequest: () => {
					setIsLoading(true);
				},
				onResponse: () => {
					setIsLoading(false);
					// Only reset widget UI, don't clear token state on errors
					if (turnstileRef.current) {
						turnstileRef.current.reset();
					}
				},
				onSuccess: handleSuccessfulLogin,
				onError: (ctx) => {
					if (ctx.error.status === 403) {
						toast.error(t("Your email has not been verified. "));
					} else if (ctx.error.status === 429) {
						toast.error(t("Too many sign-in attempts. Try again in a minute."));
					} else {
						if (ctx.error.message === "Missing CAPTCHA response") {
							toast.error(t("Captcha error"));
							router.refresh();
						}
						setIsError(true);
					}
				},
			},
		});
	}

	return (
		<>
			<h1 className="sr-only">{t("Login to RECONNED")}</h1>
			<CardHeader>
				<CardTitle className="text-2xl">{t("Login")}</CardTitle>
				<CardDescription>{t("Enter your email and password to join the world of airsoft.")}</CardDescription>
			</CardHeader>
			<CardContent>
				<Form {...form}>
					<form onSubmit={form.handleSubmit(onSubmit)} className="grid gap-4">
						<FormField
							control={form.control}
							name="email"
							render={({ field }) => (
								<FormItem>
									<Label htmlFor="email">Email</Label>
									<FormControl>
										<Input
											{...field}
											id="email"
											type="email"
											placeholder="mail@example.com"
											autoComplete="email webauthn"
											maxLength={255}
											suppressHydrationWarning
										/>
									</FormControl>
									{!!email && (
										<p className="text-sm text-muted-foreground">
											{t("The email has been filled in automatically")}{" "}
											<button
												type="button"
												className="text-foreground cursor-pointer inline underline underline-offset-4 rounded-xs focus-visible:outline-hidden focus-visible:ring-[3px] focus-visible:ring-ring/50"
												onClick={() => {
													setEmail("");
												}}
											>
												{t("Remove")}
											</button>
										</p>
									)}
									<FormMessage />
								</FormItem>
							)}
						/>

						<FormField
							control={form.control}
							name="password"
							render={({ field }) => (
								<FormItem>
									<div className="flex items-center">
										<Label htmlFor="password">{t("Password")}</Label>
										<Button
											type="button"
											onClick={async () => {
												if (isForgotPasswordLoading) {
													return;
												}
												setIsForgotPasswordLoading(true);
												const email = form.getValues("email");
												if (!email) {
													toast.error(
														t("Enter your email to receive a password reset link."),
													);
													setIsForgotPasswordLoading(false);
													return;
												}

												if (form.getFieldState("email").invalid) {
													toast.error(t("The email is not valid."));
													setIsForgotPasswordLoading(false);
													return;
												}

												await authClient.requestPasswordReset({
													email,
													redirectTo: "/reset-password",
												});
												toast.success(t("A password reset link has been sent to your email."));
												setIsForgotPasswordLoading(false);
											}}
											variant="ghost"
											className="ml-auto inline-block text-sm underline"
											disabled={isLoading || isForgotPasswordLoading}
										>
											{isForgotPasswordLoading
												? t("Just a moment...")
												: t("Forgot your password?")}
										</Button>
									</div>
									<FormControl>
										<Input
											{...field}
											id="password"
											type="password"
											autoComplete="current-password webauthn"
										/>
									</FormControl>
									<FormMessage />
								</FormItem>
							)}
						/>

						{isError && (
							<p className="text-destructive -mb-2" role="alert">
								{t("That email and password combination didn't match. Check both and try again.")}
							</p>
						)}

						<TurnstileWidget
							ref={turnstileRef}
							sitekey={env.NEXT_PUBLIC_TURNSTILE_SITE_KEY}
							onVerify={(token) => {
								if (token && token.length > 0) {
									form.setValue("turnstileToken", token, { shouldValidate: true });
								}
							}}
						/>

						{/* Gated on the Turnstile token only — that is the one prerequisite the user cannot
						    act on. Gating on full form validity hid which field still needed fixing; email
						    and password now validate on submit and surface their own inline messages. */}
						<LoaderSubmitButton
							isLoading={isLoading}
							disabled={isForgotPasswordLoading || !form.watch("turnstileToken")}
							className={cn("relative w-full", {
								"mb-4": lastMethod === "email",
							})}
						>
							<MailIcon className="w-4 h-4 inline-block" />
							{t("Login")}
							{lastMethod === "email" && (
								<span
									suppressHydrationWarning
									className="absolute w-full -z-1 -bottom-[1.35rem] bg-red-500/10 text-red-500/80 px-2 pt-3 py-0.5 rounded-b-md text-xs font-semibold"
								>
									{t("Last used")}
								</span>
							)}
						</LoaderSubmitButton>

						<div className="flex max-w-full items-center gap-2">
							<Button
								variant="outline"
								className="w-full"
								disabled={isLoading || isPasskeyLoading}
								type="button"
								onClick={async () => {
									setIsPasskeyLoading(true);
									authClient.signIn
										.passkey(
											{},
											{
												onRequest: () => {
													setIsLoading(true);
												},
												onResponse: () => {
													setIsLoading(false);
												},
												onSuccess: handleSuccessfulLogin,
												onError: () => {
													setIsError(true);
												},
											},
										)
										.then(() => {
											setIsPasskeyLoading(false);
										});
								}}
							>
								{isPasskeyLoading ? (
									<Loader />
								) : (
									<>
										<Key className="w-4 h-4 inline-block" />
										Passkey
									</>
								)}
							</Button>
							<GoogleLoginButton
								redirectTo={hasPendingMcp ? "/login?mcp=1" : redirectTo}
								wasLastMethod={lastMethod === "google"}
							/>
						</div>
					</form>
				</Form>
				<div className="mt-8 text-center text-sm">
					{t("Don't have an account?")}{" "}
					<Link
						href={redirectTo ? `/register?redirectTo=${encodeURIComponent(redirectTo)}` : "/register"}
						className="underline"
					>
						{t("Register")}
					</Link>
				</div>
			</CardContent>
		</>
	);
}
