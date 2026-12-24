package com.airling.mobile

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RadialGradient
import android.graphics.Shader
import android.os.Build
import android.util.AttributeSet
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.animation.DecelerateInterpolator
import kotlin.math.abs

class GestureLaunchView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
    defStyleAttr: Int = 0
) : View(context, attrs, defStyleAttr) {
    var onLaunch: (() -> Unit)? = null
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private var downY = 0f
    private var downX = 0f
    private var dragY = 0f
    private var launched = false
    private var thresholdCrossed = false
    private var animationProgress = 0f
    private var velocityTracker: VelocityTracker? = null

    init { isClickable = true }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val centerX = width / 2f
        val baseY = height * .72f
        val lift = if (launched) animationProgress * height * .62f else abs(dragY).coerceAtMost(height * .48f)
        val progress = if (launched) animationProgress else (abs(dragY) / (height * .26f)).coerceIn(0f, 1f)
        val alpha = if (launched) (255 * (1f - animationProgress)).toInt().coerceIn(0, 255) else 255

        // Progressive futuristic top-edge portal halo synchronized with drag progress.
        if (progress > 0.02f) {
            val portalRadius = (width * 0.28f + width * 0.36f * progress).coerceAtLeast(1f)
            paint.shader = RadialGradient(
                centerX,
                0f,
                portalRadius,
                intArrayOf(
                    ((progress * 150).toInt().coerceIn(0, 150) shl 24) or 0x55E6DF,
                    ((progress * 80).toInt().coerceIn(0, 80) shl 24) or 0x7A8BFF,
                    0x00000000
                ),
                floatArrayOf(0f, 0.45f, 1f),
                Shader.TileMode.CLAMP
            )
            paint.style = Paint.Style.FILL
            canvas.drawCircle(centerX, 0f, portalRadius, paint)
            paint.shader = null
        }

        // Energy trail connecting the anchor to the lifted file bubble.
        val path = Path().apply {
            moveTo(centerX, baseY + 24f)
            cubicTo(centerX - 18f, baseY - lift * .35f, centerX + 20f, baseY - lift * .7f, centerX, baseY - lift - 12f)
        }
        paint.shader = LinearGradient(
            centerX, baseY + 24f, centerX, (baseY - lift - 12f).coerceAtMost(baseY),
            0x337A8BFF,
            ((alpha shl 24) or 0x55E6DF),
            Shader.TileMode.CLAMP
        )
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = 3f + progress * 2.5f
        paint.strokeCap = Paint.Cap.ROUND
        canvas.drawPath(path, paint)
        paint.shader = null

        // Outer glow ring when approaching or crossing launch threshold.
        if (progress > 0.1f) {
            paint.style = Paint.Style.STROKE
            paint.strokeWidth = 2f
            paint.color = if (thresholdCrossed || launched) 0xFF9EFEFF.toInt() else 0xFF55E6DF.toInt()
            paint.alpha = (alpha * (0.35f + progress * 0.45f)).toInt().coerceIn(0, 255)
            canvas.drawCircle(centerX, baseY - lift, 32f + progress * 10f, paint)
        }

        // Main floating puck with crisp dark document emblem.
        paint.color = if (thresholdCrossed || launched) 0xFF9EFEFF.toInt() else 0xFF55E6DF.toInt()
        paint.alpha = alpha
        paint.style = Paint.Style.FILL
        canvas.drawCircle(centerX, baseY - lift, 25f + (if (launched) 12f * animationProgress else lift / 20f), paint)
        paint.color = 0xFF0B1020.toInt()
        paint.alpha = alpha
        canvas.drawRoundRect(centerX - 11f, baseY - lift - 12f, centerX + 11f, baseY - lift + 12f, 5f, 5f, paint)
        paint.color = 0xFF55E6DF.toInt()
        paint.alpha = alpha
        paint.strokeWidth = 2f
        paint.style = Paint.Style.STROKE
        canvas.drawLine(centerX - 5f, baseY - lift - 4f, centerX + 5f, baseY - lift - 4f, paint)
        canvas.drawLine(centerX - 5f, baseY - lift + 2f, centerX + 3f, baseY - lift + 2f, paint)

        paint.style = Paint.Style.FILL
        paint.color = 0xFFF3F6FF.toInt()
        paint.textAlign = Paint.Align.CENTER
        paint.textSize = 13f
        paint.alpha = 255
        val label = when {
            launched -> "SENT TO YOUR PC"
            thresholdCrossed -> "RELEASE TO LAUNCH"
            else -> "SWIPE UP OR TAP TO SEND"
        }
        canvas.drawText(label, centerX, height - 13f, paint)
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                velocityTracker?.recycle()
                velocityTracker = VelocityTracker.obtain().also { it.addMovement(event) }
                downY = event.y
                downX = event.x
                dragY = 0f
                launched = false
                invalidate()
                return true
            }
            MotionEvent.ACTION_MOVE -> {
                velocityTracker?.addMovement(event)
                dragY = (event.y - downY).coerceAtMost(0f)
                val crossed = abs(dragY) >= height * .18f
                if (crossed && !thresholdCrossed) {
                    thresholdCrossed = true
                    performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK)
                } else if (!crossed && thresholdCrossed) {
                    thresholdCrossed = false
                }
                invalidate()
                return true
            }
            MotionEvent.ACTION_UP -> {
                velocityTracker?.addMovement(event)
                velocityTracker?.computeCurrentVelocity(1000)
                val upwardVelocity = -(velocityTracker?.yVelocity ?: 0f)
                val upwardDistance = downY - event.y
                velocityTracker?.recycle()
                velocityTracker = null
                val minimumDistance = 36f * resources.displayMetrics.density
                val deliberateSwipe = upwardDistance >= height * .18f
                val quickSwipe = upwardDistance >= minimumDistance && upwardVelocity >= 500f
                if (deliberateSwipe || quickSwipe) {
                    launch()
                } else {
                    dragY = 0f
                    thresholdCrossed = false
                    invalidate()
                    val tapSlop = 12f * resources.displayMetrics.density
                    if (abs(event.y - downY) < tapSlop && abs(event.x - downX) < tapSlop) performClick()
                }
                return true
            }
            MotionEvent.ACTION_CANCEL -> {
                velocityTracker?.recycle()
                velocityTracker = null
                dragY = 0f
                thresholdCrossed = false
                invalidate()
                return true
            }
        }
        return super.onTouchEvent(event)
    }

    override fun performClick(): Boolean {
        super.performClick()
        return true
    }

    private fun launch() {
        if (launched) return
        launched = true
        thresholdCrossed = false
        val feedback = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            HapticFeedbackConstants.CONFIRM
        } else {
            HapticFeedbackConstants.LONG_PRESS
        }
        performHapticFeedback(feedback)
        ValueAnimator.ofFloat(0f, 1f).apply {
            duration = 420
            interpolator = DecelerateInterpolator()
            addUpdateListener {
                animationProgress = it.animatedValue as Float
                invalidate()
            }
            start()
        }
        postDelayed({ onLaunch?.invoke() }, 180)
    }
}
